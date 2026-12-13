mod common;

use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{InstructionData, ToAccountMetas};
use common::*;
use ed25519_dalek::Signer as _;
use solana_signer::Signer;
use tailfeed::error::TailfeedError as E;

#[test]
fn stores_a_signed_quote() {
    let mut env = setup();
    let q = quote(env.mint, 4_127_000, START_TS - 3); // $0.04127
    env.post_quote(&q).unwrap();
    let f = env.feed_state();
    assert_eq!(f.price, 4_127_000);
    assert_eq!(f.expo, -8);
    assert_eq!(f.observed_ts, START_TS - 3);
    assert_eq!(f.posted_ts, START_TS);
    assert_eq!(f.updates, 1);
    assert_eq!(f.reserve_usd_cents, 100_000_000);
    // $1M reserve, base 25 bps, $1,000 reference trade -> 25 + 20 = 45 bps
    assert_eq!(f.band_bps, 45);
}

#[test]
fn refuses_post_without_signature_check() {
    let mut env = setup();
    let payer = env.payer();
    assert_err(
        send(&mut env.svm, &payer, &[post_ix(env.feed)]),
        E::MissingSignatureCheck,
    );
}

#[test]
fn refuses_check_that_is_not_directly_before() {
    let mut env = setup();
    let payer = env.payer();
    let q = quote(env.mint, 4_127_000, START_TS);
    let filler = anchor_lang::solana_program::system_instruction::transfer(
        &payer.pubkey(),
        &payer.pubkey(),
        0,
    );
    let ixs = [
        signed_ix(&env.publisher, &q.to_bytes()),
        filler,
        post_ix(env.feed),
    ];
    assert_err(send(&mut env.svm, &payer, &ixs), E::MissingSignatureCheck);
}

#[test]
fn refuses_quote_from_another_key() {
    let mut env = setup();
    let payer = env.payer();
    let stranger = key_from(9);
    let q = quote(env.mint, 4_127_000, START_TS);
    let ixs = [signed_ix(&stranger, &q.to_bytes()), post_ix(env.feed)];
    assert_err(send(&mut env.svm, &payer, &ixs), E::UnknownPublisher);
}

#[test]
fn forged_signature_fails_in_the_precompile() {
    let mut env = setup();
    let payer = env.payer();
    let stranger = key_from(9);
    let msg = quote(env.mint, 4_127_000, START_TS).to_bytes();
    // Publisher's public key, but a signature made by someone else.
    let sig = stranger.sign(&msg).to_bytes();
    let data = ed25519_data(
        &env.publisher.verifying_key().to_bytes(),
        &sig,
        &msg,
        u16::MAX,
    );
    let res = send(
        &mut env.svm,
        &payer,
        &[ed25519_ix_raw(data), post_ix(env.feed)],
    );
    let err = res.expect_err("forged signature must fail");
    assert!(
        err.contains("InstructionError(0"),
        "the precompile should reject it: {err}"
    );
    assert_eq!(env.feed_state().updates, 0);
}

#[test]
fn refuses_offsets_that_point_elsewhere() {
    // The precompile accepts data addressed by instruction index, so a
    // signature over some other bytes could be passed off as covering the
    // quote. Only data inside the check itself (index u16::MAX) is accepted.
    let mut env = setup();
    let payer = env.payer();
    let msg = quote(env.mint, 4_127_000, START_TS).to_bytes();
    let sig = env.publisher.sign(&msg).to_bytes();
    let data = ed25519_data(&env.publisher.verifying_key().to_bytes(), &sig, &msg, 0);
    let res = send(
        &mut env.svm,
        &payer,
        &[ed25519_ix_raw(data), post_ix(env.feed)],
    );
    assert_err(res, E::BadSignatureLayout);
}

#[test]
fn refuses_more_than_one_signature() {
    let mut env = setup();
    let payer = env.payer();
    let msg = quote(env.mint, 4_127_000, START_TS).to_bytes();
    let mut ix = signed_ix(&env.publisher, &msg);
    ix.data[0] = 2;
    let res = send(&mut env.svm, &payer, &[ix, post_ix(env.feed)]);
    assert!(res.is_err(), "two signatures with one entry must not pass");
    assert_eq!(env.feed_state().updates, 0);
}

#[test]
fn refuses_replayed_quote() {
    let mut env = setup();
    let q = quote(env.mint, 4_127_000, START_TS - 3);
    env.post_quote(&q).unwrap();
    assert_err(env.post_quote(&q), E::QuoteNotNewer);
}

#[test]
fn refuses_older_quote_after_newer_one() {
    let mut env = setup();
    env.post_quote(&quote(env.mint, 4_127_000, START_TS - 2))
        .unwrap();
    assert_err(
        env.post_quote(&quote(env.mint, 4_100_000, START_TS - 10)),
        E::QuoteNotNewer,
    );
}

#[test]
fn refuses_stale_quote() {
    let mut env = setup();
    assert_err(
        env.post_quote(&quote(env.mint, 4_127_000, START_TS - 61)),
        E::QuoteTooOld,
    );
    env.post_quote(&quote(env.mint, 4_127_000, START_TS - 60))
        .unwrap();
}

#[test]
fn refuses_quote_from_the_future() {
    let mut env = setup();
    assert_err(
        env.post_quote(&quote(env.mint, 4_127_000, START_TS + 31)),
        E::QuoteFromFuture,
    );
    env.post_quote(&quote(env.mint, 4_127_000, START_TS + 30))
        .unwrap();
}

#[test]
fn refuses_big_jump_until_cooldown_passes() {
    let mut env = setup();
    env.post_quote(&quote(env.mint, 100_000_000, START_TS))
        .unwrap();

    set_time(&mut env.svm, START_TS + 10);
    // +50% within the cooldown is refused.
    assert_err(
        env.post_quote(&quote(env.mint, 150_000_000, START_TS + 10)),
        E::PriceJumped,
    );
    // +29% is within the 30% limit.
    env.post_quote(&quote(env.mint, 129_000_000, START_TS + 10))
        .unwrap();

    // Once the cooldown has passed since the last post, the move is accepted.
    set_time(&mut env.svm, START_TS + 10 + 300);
    env.post_quote(&quote(env.mint, 260_000_000, START_TS + 310))
        .unwrap();
    assert_eq!(env.feed_state().price, 260_000_000);
    assert_eq!(env.feed_state().updates, 3);
}

#[test]
fn refuses_quote_for_another_mint() {
    let mut env = setup();
    let other = anchor_lang::prelude::Pubkey::new_unique();
    assert_err(
        env.post_quote(&quote(other, 4_127_000, START_TS)),
        E::BadQuote,
    );
}

#[test]
fn refuses_quote_for_another_program() {
    let mut env = setup();
    let mut q = quote(env.mint, 4_127_000, START_TS);
    q.program_id = anchor_lang::prelude::Pubkey::new_unique();
    assert_err(env.post_quote(&q), E::BadQuote);
}

#[test]
fn refuses_zero_price() {
    let mut env = setup();
    assert_err(env.post_quote(&quote(env.mint, 0, START_TS)), E::BadPrice);
}

#[test]
fn refuses_malformed_message() {
    let mut env = setup();
    let payer = env.payer();
    let mut msg = quote(env.mint, 4_127_000, START_TS).to_bytes().to_vec();
    msg.push(0);
    let ixs = [signed_ix(&env.publisher, &msg), post_ix(env.feed)];
    assert_err(send(&mut env.svm, &payer, &ixs), E::BadQuote);
}

#[test]
fn only_admin_changes_config() {
    let mut env = setup();
    let intruder = env.payer();
    let new_publisher = pubkey_of(&key_from(9));
    let ix = |admin| {
        Instruction::new_with_bytes(
            tailfeed::ID,
            &tailfeed::instruction::SetConfig {
                new_admin: admin,
                publisher: new_publisher,
                guards: GUARDS,
            }
            .data(),
            tailfeed::accounts::SetConfig {
                admin,
                config: config_pda(),
            }
            .to_account_metas(None),
        )
    };
    let res = send(&mut env.svm, &intruder, &[ix(intruder.pubkey())]);
    assert!(res.is_err());
    assert_eq!(env.config_state().publisher, pubkey_of(&env.publisher));

    let admin = env.admin.insecure_clone();
    send(&mut env.svm, &admin, &[ix(admin.pubkey())]).unwrap();
    assert_eq!(env.config_state().publisher, new_publisher);
    // The old publisher's quotes no longer count.
    assert_err(
        env.post_quote(&quote(env.mint, 4_127_000, START_TS)),
        E::UnknownPublisher,
    );
}

#[test]
fn refuses_bad_guard_settings() {
    let mut env = setup();
    let admin = env.admin.insecure_clone();
    let mut guards = GUARDS;
    guards.max_quote_age_secs = 0;
    let ix = Instruction::new_with_bytes(
        tailfeed::ID,
        &tailfeed::instruction::SetConfig {
            new_admin: admin.pubkey(),
            publisher: pubkey_of(&env.publisher),
            guards,
        }
        .data(),
        tailfeed::accounts::SetConfig {
            admin: admin.pubkey(),
            config: config_pda(),
        }
        .to_account_metas(None),
    );
    assert_err(send(&mut env.svm, &admin, &[ix]), E::BadConfig);
}

#[test]
fn feed_is_one_per_mint() {
    let mut env = setup();
    let payer = env.payer();
    let res = send(
        &mut env.svm,
        &payer,
        &[create_feed_ix(&payer.pubkey(), &env.mint)],
    );
    assert!(res.is_err(), "a second feed for the same mint must fail");
}

#[test]
fn keeps_a_thirty_minute_average() {
    let mut env = setup();
    env.post_quote(&quote(env.mint, 100_000_000, START_TS))
        .unwrap();
    // The first post starts the average at the price.
    assert_eq!(env.feed_state().ema_e18, 1_000_000_000_000_000_000);

    // A +20% move 300 seconds later moves the average by 300 / 2,100 of the
    // gap: 1.0 + 0.2 * 0.142857 = 1.0285714.
    set_time(&mut env.svm, START_TS + 300);
    env.post_quote(&quote(env.mint, 120_000_000, START_TS + 300))
        .unwrap();
    assert_eq!(env.feed_state().ema_e18, 1_028_571_400_000_000_000);
}

#[test]
fn a_post_after_a_quiet_spell_counts_as_five_minutes() {
    let mut env = setup();
    env.post_quote(&quote(env.mint, 100_000_000, START_TS))
        .unwrap();
    // Six hours later the jump guard has lapsed and a tenfold price is
    // accepted, but it moves the average only as far as a post five minutes
    // later would: 1.0 + 9.0 * 0.142857 = 2.285713.
    let later = START_TS + 6 * 3_600;
    set_time(&mut env.svm, later);
    env.post_quote(&quote(env.mint, 1_000_000_000, later))
        .unwrap();
    assert_eq!(env.feed_state().ema_e18, 2_285_713_000_000_000_000);
}

#[test]
fn stores_the_signed_risk_flags() {
    let mut env = setup();
    let mut q = quote(env.mint, 4_127_000, START_TS);
    q.risk_flags = tailfeed::risk::MINT_AUTHORITY | tailfeed::risk::HONEYPOT_UNKNOWN;
    env.post_quote(&q).unwrap();
    assert_eq!(
        env.feed_state().risk_flags,
        tailfeed::risk::MINT_AUTHORITY | tailfeed::risk::HONEYPOT_UNKNOWN
    );
}

#[test]
fn refuses_risk_flags_that_mean_nothing() {
    let mut env = setup();
    let mut q = quote(env.mint, 4_127_000, START_TS);
    q.risk_flags = 1 << 3; // not a defined flag
    assert_err(env.post_quote(&q), E::BadQuote);
    // Reported and unknown for the same check cannot both be true.
    q.risk_flags = tailfeed::risk::HONEYPOT | tailfeed::risk::HONEYPOT_UNKNOWN;
    assert_err(env.post_quote(&q), E::BadQuote);
}
