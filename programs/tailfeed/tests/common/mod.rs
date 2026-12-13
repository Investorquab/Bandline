#![allow(dead_code)]

use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{instruction::Instruction, system_program},
    AccountDeserialize, InstructionData, ToAccountMetas,
};
use ed25519_dalek::{Signer as _, SigningKey};
use litesvm::LiteSVM;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use tailfeed::{message::Quote, Config, Feed, GuardSettings, CONFIG_SEED, FEED_SEED};

pub const START_TS: i64 = 1_800_000_000;

pub const GUARDS: GuardSettings = GuardSettings {
    max_quote_age_secs: 60,
    max_move_bps: 3_000,
    move_cooldown_secs: 300,
    band_base_bps: 25,
    band_ref_trade_usd: 1_000,
};

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub publisher: SigningKey,
    pub mint: Pubkey,
    pub config: Pubkey,
    pub feed: Pubkey,
}

pub fn key_from(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

pub fn pubkey_of(k: &SigningKey) -> Pubkey {
    Pubkey::new_from_array(k.verifying_key().to_bytes())
}

pub fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[CONFIG_SEED], &tailfeed::ID).0
}

pub fn feed_pda(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[FEED_SEED, mint.as_ref()], &tailfeed::ID).0
}

pub fn send(svm: &mut LiteSVM, payer: &Keypair, ixs: &[Instruction]) -> Result<(), String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[payer]).unwrap();
    svm.send_transaction(tx)
        .map(|_| ())
        .map_err(|e| format!("{:?} {}", e.err, e.meta.logs.join("\n")))
}

pub fn set_time(svm: &mut LiteSVM, ts: i64) {
    let mut clock: Clock = svm.get_sysvar();
    clock.unix_timestamp = ts;
    clock.slot += 10;
    svm.set_sysvar(&clock);
}

pub fn now(svm: &LiteSVM) -> i64 {
    svm.get_sysvar::<Clock>().unix_timestamp
}

pub fn setup() -> Env {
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
    set_time(&mut svm, START_TS);
    let admin = Keypair::new();
    set_upgrade_authority(&mut svm, &admin.pubkey());
    svm.airdrop(&admin.pubkey(), 10_000_000_000).unwrap();
    let publisher = key_from(7);
    let mint = Pubkey::new_unique();
    let config = config_pda();
    let feed = feed_pda(&mint);

    let init = Instruction::new_with_bytes(
        tailfeed::ID,
        &tailfeed::instruction::Initialize {
            publisher: pubkey_of(&publisher),
            guards: GUARDS,
        }
        .data(),
        tailfeed::accounts::Initialize {
            admin: admin.pubkey(),
            config,
            program: tailfeed::ID,
            program_data: program_data_pda(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    send(&mut svm, &admin, &[init]).unwrap();
    let create = create_feed_ix(&admin.pubkey(), &mint);
    send(&mut svm, &admin, &[create]).unwrap();
    Env {
        svm,
        admin,
        publisher,
        mint,
        config,
        feed,
    }
}

/// Makes `authority` the upgrade authority of the Tailfeed program loaded in `svm`.
pub fn set_upgrade_authority(svm: &mut LiteSVM, authority: &Pubkey) {
    let addr = program_data_pda();
    let mut acc = svm.get_account(&addr).unwrap();
    // ProgramData header: tag (4), slot (8), Option<authority> (1 + 32).
    acc.data[12] = 1;
    acc.data[13..45].copy_from_slice(authority.as_ref());
    svm.set_account(addr, acc).unwrap();
}

pub fn program_data_pda() -> Pubkey {
    Pubkey::find_program_address(
        &[tailfeed::ID.as_ref()],
        &solana_sdk_ids::bpf_loader_upgradeable::ID,
    )
    .0
}

pub fn create_feed_ix(payer: &Pubkey, mint: &Pubkey) -> Instruction {
    Instruction::new_with_bytes(
        tailfeed::ID,
        &tailfeed::instruction::CreateFeed { mint: *mint }.data(),
        tailfeed::accounts::CreateFeed {
            payer: *payer,
            feed: feed_pda(mint),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

pub fn quote(mint: Pubkey, price: u64, observed_ts: i64) -> Quote {
    Quote {
        program_id: tailfeed::ID,
        mint,
        price,
        expo: -8,
        reserve_usd_cents: 100_000_000, // $1M
        volume_24h_usd_cents: 25_000_000,
        last_trade_ts: observed_ts - 5,
        observed_ts,
        decimals: 6,
        risk_flags: 0,
    }
}

pub const PUBKEY_OFFSET: u16 = 16;
pub const SIG_OFFSET: u16 = 48;
pub const MSG_OFFSET: u16 = 112;

/// Builds Ed25519 precompile data with explicit offsets and indices.
pub fn ed25519_data(pubkey: &[u8; 32], sig: &[u8; 64], msg: &[u8], ix_index: u16) -> Vec<u8> {
    let mut d = vec![1u8, 0u8];
    for v in [
        SIG_OFFSET,
        ix_index,
        PUBKEY_OFFSET,
        ix_index,
        MSG_OFFSET,
        msg.len() as u16,
        ix_index,
    ] {
        d.extend_from_slice(&v.to_le_bytes());
    }
    d.extend_from_slice(pubkey);
    d.extend_from_slice(sig);
    d.extend_from_slice(msg);
    d
}

pub fn ed25519_ix_raw(data: Vec<u8>) -> Instruction {
    Instruction {
        program_id: solana_sdk_ids::ed25519_program::ID,
        accounts: vec![],
        data,
    }
}

pub fn signed_ix(signer: &SigningKey, msg: &[u8]) -> Instruction {
    let sig = signer.sign(msg).to_bytes();
    ed25519_ix_raw(ed25519_data(
        &signer.verifying_key().to_bytes(),
        &sig,
        msg,
        u16::MAX,
    ))
}

pub fn post_ix(feed: Pubkey) -> Instruction {
    Instruction::new_with_bytes(
        tailfeed::ID,
        &tailfeed::instruction::PostUpdate {}.data(),
        tailfeed::accounts::PostUpdate {
            config: config_pda(),
            feed,
            instructions: solana_sdk_ids::sysvar::instructions::ID,
        }
        .to_account_metas(None),
    )
}

impl Env {
    pub fn post_quote(&mut self, q: &Quote) -> Result<(), String> {
        let msg = q.to_bytes();
        let ixs = [signed_ix(&self.publisher, &msg), post_ix(self.feed)];
        let payer = Keypair::new();
        self.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
        send(&mut self.svm, &payer, &ixs)
    }

    pub fn feed_state(&self) -> Feed {
        let acc = self.svm.get_account(&self.feed).unwrap();
        Feed::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    pub fn config_state(&self) -> Config {
        let acc = self.svm.get_account(&self.config).unwrap();
        Config::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    pub fn payer(&mut self) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap();
        k
    }
}

pub fn code(e: tailfeed::error::TailfeedError) -> String {
    format!("Custom({})", u32::from(e))
}

pub fn assert_err(res: Result<(), String>, e: tailfeed::error::TailfeedError) {
    let want = code(e);
    match res {
        Ok(()) => panic!("expected {want}, but the transaction succeeded"),
        Err(msg) => assert!(msg.contains(&want), "expected {want}, got: {msg}"),
    }
}
