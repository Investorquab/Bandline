use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";

#[constant]
pub const FEED_SEED: &[u8] = b"feed";

/// First 8 bytes of every signed quote. Changes if the layout changes.
pub const QUOTE_TAG: [u8; 8] = *b"TAILFD03";

/// Length of a signed quote in bytes (see `message.rs`).
pub const QUOTE_LEN: usize = 118;

/// Most decimals a token may have.
pub const MAX_DECIMALS: u8 = 18;

/// Basis points in one whole (100%).
pub const BPS: u64 = 10_000;

/// A quote may be dated at most this far ahead of the cluster clock.
pub const MAX_CLOCK_SKEW_SECS: i64 = 30;

/// Time constant of each feed's moving average, in seconds. A post that
/// lands `dt` seconds after the last one moves the average
/// `dt / (dt + EMA_TIME_CONSTANT_SECS)` of the way to the new price.
pub const EMA_TIME_CONSTANT_SECS: i64 = 1_800;
/// Most seconds one post can count toward the average. Past the move
/// cooldown the feed's jump guard no longer applies, so a post after a quiet
/// spell must not drag the average with it: it counts as five minutes at
/// most, about 14% of the way to the new price.
pub const EMA_MAX_STEP_SECS: i64 = 300;
