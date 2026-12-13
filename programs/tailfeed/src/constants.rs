use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";

#[constant]
pub const FEED_SEED: &[u8] = b"feed";

/// First 8 bytes of every signed quote. Changes if the layout changes.
pub const QUOTE_TAG: [u8; 8] = *b"TAILFD02";

/// Length of a signed quote in bytes (see `message.rs`).
pub const QUOTE_LEN: usize = 117;

/// Most decimals a token may have.
pub const MAX_DECIMALS: u8 = 18;

/// Basis points in one whole (100%).
pub const BPS: u64 = 10_000;

/// A quote may be dated at most this far ahead of the cluster clock.
pub const MAX_CLOCK_SKEW_SECS: i64 = 30;
