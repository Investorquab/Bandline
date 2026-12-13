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
        include_bytes!(concat!(
            env!("CARGO_TARGET_TMPDIR"),
            "/../deploy/tailfeed.so"
        )),
    )
    .unwrap();
    svm.add_program(
        tailvault::ID,
        include_bytes!(concat!(
            env!("CARGO_TARGET_TMPDIR"),
            "/../deploy/tailvault.so"
        )),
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
        let q = Quote {
            program_id: tailfeed::ID,
            mint: self.mint,
            price: 4_127_000,
            expo: -8,
            reserve_usd_cents,
            volume_24h_usd_cents: 0,
            last_trade_ts: observed_ts,
            observed_ts,
            decimals: 6,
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
// band is 45 bps, so the low edge is $4,108.42 and 40% of it is $1,643.36.

#[test]
fn allows_a_loan_inside_the_limit() {
    let mut env = setup();
    env.post(100_000_000, T0);
    env.check(100_000_000_000, 164_336).unwrap();
}

#[test]
fn refuses_a_loan_over_the_limit() {
    let mut env = setup();
    env.post(100_000_000, T0);
    assert_refused(
        env.check(100_000_000_000, 164_337),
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
    assert_refused(
        env.check(100_000_000_000, 100),
        VaultError::ThinLiquidity,
    );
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
    assert_refused(env.check(100_000_000_000, 100_000_000), VaultError::BorrowTooLarge);
    env.check(100_000_000_000, 164_336).unwrap();
}
