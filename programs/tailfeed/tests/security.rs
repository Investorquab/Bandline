//! Attacks found in the internal audit, kept as regression tests.
mod common;

use anchor_lang::{
    prelude::Pubkey,
    solana_program::{instruction::Instruction, system_program},
    InstructionData, ToAccountMetas,
};
use common::*;
use litesvm::LiteSVM;
use solana_keypair::Keypair;
use solana_signer::Signer;
use tailfeed::error::TailfeedError as E;

/// A freshly deployed, not yet initialized Tailfeed whose upgrade authority is `deployer`.
fn fresh(deployer: &Pubkey) -> LiteSVM {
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
    set_upgrade_authority(&mut svm, deployer);
    set_time(&mut svm, START_TS);
    svm
}

fn init_ix(admin: &Pubkey, publisher: Pubkey) -> Instruction {
    Instruction::new_with_bytes(
        tailfeed::ID,
        &tailfeed::instruction::Initialize {
            publisher,
            guards: GUARDS,
        }
        .data(),
        tailfeed::accounts::Initialize {
            admin: *admin,
            config: config_pda(),
            program: tailfeed::ID,
            program_data: program_data_pda(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

/// F-1: between deploy and initialize, anyone could initialize first and
/// make their own key the publisher.
#[test]
fn only_the_upgrade_authority_can_initialize() {
    let deployer = Keypair::new();
    let attacker = Keypair::new();
    let mut svm = fresh(&deployer.pubkey());
    svm.airdrop(&deployer.pubkey(), 10_000_000_000).unwrap();
    svm.airdrop(&attacker.pubkey(), 10_000_000_000).unwrap();

    let evil = pubkey_of(&key_from(66));
    let res = send(&mut svm, &attacker, &[init_ix(&attacker.pubkey(), evil)]);
    assert!(res.is_err(), "an outsider initialized the program");
    assert!(svm
        .get_account(&config_pda())
        .is_none_or(|a| a.data.is_empty()));

    send(
        &mut svm,
        &deployer,
        &[init_ix(&deployer.pubkey(), pubkey_of(&key_from(7)))],
    )
    .unwrap();
}

/// F-1 re-attack: a look-alike program data account doesn't pass.
#[test]
fn a_fake_program_data_account_does_not_pass() {
    let deployer = Keypair::new();
    let attacker = Keypair::new();
    let mut svm = fresh(&deployer.pubkey());
    svm.airdrop(&attacker.pubkey(), 10_000_000_000).unwrap();
    let mut ix = init_ix(&attacker.pubkey(), pubkey_of(&key_from(66)));
    // An account the attacker controls, laid out like program data naming them.
    let fake = Pubkey::new_unique();
    let mut data = vec![0u8; 45];
    data[0] = 3;
    data[12] = 1;
    data[13..45].copy_from_slice(attacker.pubkey().as_ref());
    svm.set_account(
        fake,
        solana_account::Account {
            lamports: 1_000_000,
            data,
            owner: attacker.pubkey(),
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
    ix.accounts[3].pubkey = fake;
    assert!(send(&mut svm, &attacker, &[ix]).is_err());
}

/// F-1: once the upgrade authority is removed, nobody can initialize.
#[test]
fn an_immutable_program_cannot_be_initialized_by_anyone() {
    let mut svm = fresh(&Pubkey::default());
    let pd = program_data_pda();
    let mut acc = svm.get_account(&pd).unwrap();
    acc.data[12] = 0; // no upgrade authority
    svm.set_account(pd, acc).unwrap();
    let k = Keypair::new();
    svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
    assert!(send(
        &mut svm,
        &k,
        &[init_ix(&k.pubkey(), pubkey_of(&key_from(7)))]
    )
    .is_err());
}

/// F-6: a price so small that it scales to zero at 18 decimals was stored,
/// which made the next post look like an infinite move and lent at zero.
#[test]
fn refuses_price_that_scales_to_zero() {
    let mut env = setup();
    let mut q = quote(env.mint, 5, START_TS);
    q.expo = -30;
    assert_err(env.post_quote(&q), E::BadPrice);
}

/// F-2: decimals are signed with the price and can't change afterwards.
#[test]
fn keeps_the_first_signed_decimals() {
    let mut env = setup();
    env.post_quote(&quote(env.mint, 4_127_000, START_TS))
        .unwrap();
    assert_eq!(env.feed_state().decimals, 6);
    let mut q = quote(env.mint, 4_127_000, START_TS + 1);
    q.decimals = 0;
    assert_err(env.post_quote(&q), E::DecimalsChanged);
}

#[test]
fn refuses_more_than_eighteen_decimals() {
    let mut env = setup();
    let mut q = quote(env.mint, 4_127_000, START_TS);
    q.decimals = 19;
    assert_err(env.post_quote(&q), E::BadQuote);
}
