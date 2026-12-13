//! Runs Tailfeed and Tailvault together: a signed post, then borrow checks
//! that pass or are refused for the reason the vault names.

use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{instruction::Instruction, system_program},
    InstructionData, ToAccountMetas,
};
use ed25519_dalek::{Signer as _, SigningKey};
use litesvm::LiteSVM;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use tailfeed::{message::Quote, GuardSettings, CONFIG_SEED, FEED_SEED};
use tailvault::error::VaultError;

const T0: i64 = 1_800_000_000;

struct Env {
    svm: LiteSVM,
    payer: Keypair,
    publisher: SigningKey,
    mint: Pubkey,
    feed: Pubkey,
}

fn send(svm: &mut LiteSVM, payer: &Keypair, ixs: &[Instruction]) -> Result<(), String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[payer]).unwrap();
    svm.send_transaction(tx)
        .map(|_| ())
        .map_err(|e| format!("{:?} {}", e.err, e.meta.logs.join("\n")))
}

fn set_time(svm: &mut LiteSVM, ts: i64) {
    let mut c: Clock = svm.get_sysvar();
    c.unix_timestamp = ts;
    c.slot += 10;
    svm.set_sysvar(&c);
}

fn setup() -> Env {
    setup_with(1_000)
}

fn setup_with(band_ref_trade_usd: u32) -> Env {
    let mut svm = LiteSVM::new();
    svm.add_program(
        tailfeed::ID,
        &std::fs::read(concat!(
            env!("CARGO_TARGET_TMPDIR"),
            "/../deploy/tailfeed.so"
        ))
        .expect("build the programs first: pnpm programs:build"),
    )
    .unwrap();
    svm.add_program(
        tailvault::ID,
        &std::fs::read(concat!(
            env!("CARGO_TARGET_TMPDIR"),
            "/../deploy/tailvault.so"
        ))
        .expect("build the programs first: pnpm programs:build"),
    )
    .unwrap();
    set_time(&mut svm, T0);
    // The test payer stands in for the deployer: only the upgrade authority may initialize.
    let pd = Pubkey::find_program_address(
        &[tailfeed::ID.as_ref()],
        &solana_sdk_ids::bpf_loader_upgradeable::ID,
    )
    .0;
    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();
    let mut acc = svm.get_account(&pd).unwrap();
    acc.data[12] = 1; // ProgramData: tag (4), slot (8), then Some(authority)
    acc.data[13..45].copy_from_slice(payer.pubkey().as_ref());
    svm.set_account(pd, acc).unwrap();
    let publisher = SigningKey::from_bytes(&[7; 32]);
    let mint = Pubkey::new_unique();
    let config = Pubkey::find_program_address(&[CONFIG_SEED], &tailfeed::ID).0;
    let feed = Pubkey::find_program_address(&[FEED_SEED, mint.as_ref()], &tailfeed::ID).0;
    let guards = GuardSettings {
        max_quote_age_secs: 60,
        max_move_bps: 3_000,
        move_cooldown_secs: 300,
        band_base_bps: 25,
        band_ref_trade_usd,
    };
    let init = Instruction::new_with_bytes(
        tailfeed::ID,
        &tailfeed::instruction::Initialize {
            publisher: Pubkey::new_from_array(publisher.verifying_key().to_bytes()),
            guards,
        }
        .data(),
        tailfeed::accounts::Initialize {
            admin: payer.pubkey(),
            config,
            program: tailfeed::ID,
            program_data: pd,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    let create = Instruction::new_with_bytes(
        tailfeed::ID,
        &tailfeed::instruction::CreateFeed { mint }.data(),
        tailfeed::accounts::CreateFeed {
            payer: payer.pubkey(),
            feed,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    send(&mut svm, &payer, &[init, create]).unwrap();
    Env {
        svm,
        payer,
        publisher,
        mint,
        feed,
    }
}

impl Env {
    /// Posts $0.04127 with the given reserve, read from CoinGecko at `observed_ts`.
    fn post(&mut self, reserve_usd_cents: u64, observed_ts: i64) {
        self.post_with(4_127_000, reserve_usd_cents, observed_ts, 0);
    }

    /// Posts a price (8 decimals) and the token's risk flags.
    fn post_with(&mut self, price: u64, reserve_usd_cents: u64, observed_ts: i64, risk_flags: u8) {
        let q = Quote {
            program_id: tailfeed::ID,
            mint: self.mint,
            price,
            expo: -8,
            reserve_usd_cents,
            volume_24h_usd_cents: 0,
            last_trade_ts: observed_ts,
            observed_ts,
            decimals: 6,
            risk_flags,
        };
        let msg = q.to_bytes();
        let sig = self.publisher.sign(&msg).to_bytes();
        let mut data = vec![1u8, 0];
        for v in [
            48u16,
            u16::MAX,
            16,
            u16::MAX,
            112,
            msg.len() as u16,
            u16::MAX,
        ] {
            data.extend_from_slice(&v.to_le_bytes());
        }
        data.extend_from_slice(&self.publisher.verifying_key().to_bytes());
        data.extend_from_slice(&sig);
        data.extend_from_slice(&msg);
        let check = Instruction {
            program_id: solana_sdk_ids::ed25519_program::ID,
            accounts: vec![],
            data,
        };
        let post = Instruction::new_with_bytes(
            tailfeed::ID,
            &tailfeed::instruction::PostUpdate {}.data(),
            tailfeed::accounts::PostUpdate {
                config: Pubkey::find_program_address(&[CONFIG_SEED], &tailfeed::ID).0,
                feed: self.feed,
                instructions: solana_sdk_ids::sysvar::instructions::ID,
            }
            .to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        send(&mut self.svm, &payer, &[check, post]).unwrap();
    }

    fn check(&mut self, amount: u64, borrow_cents: u64) -> Result<(), String> {
        let ix = Instruction::new_with_bytes(
            tailvault::ID,
            &tailvault::instruction::CheckBorrow {
                collateral_amount: amount,
                borrow_usd_cents: borrow_cents,
            }
            .data(),
            tailvault::accounts::CheckBorrow { feed: self.feed }.to_account_metas(None),
        );
        let payer = self.payer.insecure_clone();
        send(&mut self.svm, &payer, &[ix])
    }
}

fn assert_refused(res: Result<(), String>, e: VaultError) {
    let want = format!("Custom({})", u32::from(e));
    match res {
        Ok(()) => panic!("expected {want}, but the borrow was allowed"),
        Err(m) => assert!(m.contains(&want), "expected {want}, got: {m}"),
    }
}

// 100,000 tokens (6 decimals) at $0.04127 = $4,127. With a $1M reserve the
// band is 45 bps, so the low edge is $4,108.42. Selling that into a pool
// with $500,000 on each side returns $4,074.93, and 40% of it is $1,629.97.

#[test]
fn allows_a_loan_inside_the_limit() {
    let mut env = setup();
    env.post(100_000_000, T0);
    env.check(100_000_000_000, 162_997).unwrap();
}

#[test]
fn refuses_a_loan_over_the_limit() {
    let mut env = setup();
    env.post(100_000_000, T0);
    assert_refused(
        env.check(100_000_000_000, 162_998),
        VaultError::BorrowTooLarge,
    );
}

#[test]
fn refuses_before_any_price() {
    let mut env = setup();
    assert_refused(env.check(1, 1), VaultError::FeedNeverPosted);
}

#[test]
fn refuses_a_stale_price() {
    let mut env = setup();
    env.post(100_000_000, T0);
    set_time(&mut env.svm, T0 + 121);
    assert_refused(env.check(100_000_000_000, 100), VaultError::FeedStale);
}

#[test]
fn refuses_thin_liquidity() {
    let mut env = setup();
    env.post(2_400_000, T0); // $24,000 reserve, under the $25,000 floor
    assert_refused(env.check(100_000_000_000, 100), VaultError::ThinLiquidity);
}

#[test]
fn refuses_a_wide_band() {
    // With a $10,000 reference trade, a $100,000 reserve gives a band of
    // 25 + 2,000 = 2,025 bps, wider than the vault's 1,500.
    let mut env = setup_with(10_000);
    env.post(10_000_000, T0);
    assert_refused(env.check(100_000_000_000, 100), VaultError::BandTooWide);
}

#[test]
fn refuses_a_feed_owned_by_another_program() {
    let mut env = setup();
    // A look-alike account at a different address, owned by the vault itself.
    let fake = Pubkey::new_unique();
    let real = env.svm.get_account(&env.feed).unwrap();
    let mut copy = real.clone();
    copy.owner = tailvault::ID;
    env.svm.set_account(fake, copy).unwrap();
    env.feed = fake;
    assert!(env.check(1, 1).is_err());
}

/// F-2: the caller used to pass the token's decimals, so saying 0 for a
/// 6-decimal token made the collateral look a million times bigger. The
/// decimals now come from the signed quote; there is nothing to pass.
#[test]
fn values_collateral_with_the_signed_decimals() {
    let mut env = setup();
    env.post(100_000_000, T0);
    assert_refused(
        env.check(100_000_000_000, 100_000_000),
        VaultError::BorrowTooLarge,
    );
    env.check(100_000_000_000, 162_997).unwrap();
}

/// A position worth half the pool would move the price a long way on the way
/// out. 10 million tokens quote at $410,842 but sell for about $225,529, so
/// the vault lends 40% of the second figure, not the first.
#[test]
fn values_a_large_position_at_what_it_would_sell_for() {
    let mut env = setup();
    env.post(100_000_000, T0);
    env.check(10_000_000_000_000, 9_021_157).unwrap();
    assert_refused(
        env.check(10_000_000_000_000, 9_021_158),
        VaultError::BorrowTooLarge,
    );
    // The size-blind limit would have been 40% of $410,842.
    assert_refused(
        env.check(10_000_000_000_000, 16_433_714),
        VaultError::BorrowTooLarge,
    );
}

/// Pump and borrow: a 15% jump inside the guard is accepted by the feed, but
/// the vault prices collateral at the lower of the new price and the 30-minute
/// average, so the jump does not raise the limit by 15%.
#[test]
fn lends_against_the_average_after_a_jump() {
    let mut env = setup();
    env.post(100_000_000, T0);
    set_time(&mut env.svm, T0 + 301);
    env.post_with(4_746_050, 100_000_000, T0 + 301, 0);
    env.check(100_000_000_000, 166_461).unwrap();
    assert_refused(
        env.check(100_000_000_000, 166_462),
        VaultError::BorrowTooLarge,
    );
}

/// A 29% jump passes the feed's 30% guard, but it sits 2,386 bps from the
/// average, past the vault's 2,000, so the vault waits it out.
#[test]
fn refuses_a_price_far_from_its_average() {
    let mut env = setup();
    env.post(100_000_000, T0);
    set_time(&mut env.svm, T0 + 301);
    env.post_with(5_323_830, 100_000_000, T0 + 301, 0);
    assert_refused(env.check(100_000_000_000, 100), VaultError::PriceMovingFast);
}

#[test]
fn refuses_a_token_whose_supply_can_still_be_minted() {
    let mut env = setup();
    env.post_with(4_127_000, 100_000_000, T0, tailfeed::risk::MINT_AUTHORITY);
    assert_refused(env.check(100_000_000_000, 100), VaultError::TokenRisk);
}

#[test]
fn refuses_a_token_reported_as_a_honeypot() {
    let mut env = setup();
    env.post_with(4_127_000, 100_000_000, T0, tailfeed::risk::HONEYPOT);
    assert_refused(env.check(100_000_000_000, 100), VaultError::TokenRisk);
}

/// Unknown answers are recorded but do not block the loan: the vault refuses
/// only what CoinGecko reported.
#[test]
fn lends_when_the_risk_checks_are_unknown() {
    let mut env = setup();
    let unknown = tailfeed::risk::MINT_AUTHORITY_UNKNOWN
        | tailfeed::risk::FREEZE_AUTHORITY_UNKNOWN
        | tailfeed::risk::HONEYPOT_UNKNOWN;
    env.post_with(4_127_000, 100_000_000, T0, unknown);
    env.check(100_000_000_000, 162_997).unwrap();
}

/// After a quiet spell the feed's move guard no longer applies, so the
/// average is what stands between a pushed price and a loan. A tenfold jump
/// two hours or six hours after the last post must still wait.
#[test]
fn refuses_a_jump_after_the_feed_went_quiet() {
    for quiet in [2 * 3_600, 6 * 3_600] {
        let mut env = setup();
        env.post(100_000_000, T0);
        set_time(&mut env.svm, T0 + quiet);
        env.post_with(41_270_000, 100_000_000, T0 + quiet, 0);
        assert_refused(env.check(100_000_000_000, 100), VaultError::PriceMovingFast);
    }
}
