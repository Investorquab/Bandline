//! The quote the publisher signs. Little-endian, 118 bytes:
//!
//! | bytes   | field                 |
//! |---------|-----------------------|
//! | 0..8    | tag `TAILFD03`        |
//! | 8..40   | Tailfeed program id   |
//! | 40..72  | token mint            |
//! | 72..80  | price mantissa (u64)  |
//! | 80..84  | price exponent (i32)  |
//! | 84..92  | reserve, USD cents    |
//! | 92..100 | 24 h volume, USD cents|
//! | 100..108| last trade, unix secs (0 if CoinGecko gave none) |
//! | 108..116| time the signer read CoinGecko, unix secs |
//! | 116     | token decimals, as CoinGecko reports them |
//! | 117     | token risk flags from CoinGecko token info (see `risk`) |
//!
//! The decimals are signed with the price so a reader values base units
//! without trusting whoever calls it, and without the mint account, which
//! doesn't exist on devnet for a mainnet token.

use anchor_lang::prelude::*;

use crate::constants::{QUOTE_LEN, QUOTE_TAG};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quote {
    pub program_id: Pubkey,
    pub mint: Pubkey,
    pub price: u64,
    pub expo: i32,
    pub reserve_usd_cents: u64,
    pub volume_24h_usd_cents: u64,
    pub last_trade_ts: i64,
    pub observed_ts: i64,
    pub decimals: u8,
    pub risk_flags: u8,
}

fn u64_at(b: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(b[at..at + 8].try_into().unwrap())
}
fn i64_at(b: &[u8], at: usize) -> i64 {
    i64::from_le_bytes(b[at..at + 8].try_into().unwrap())
}

impl Quote {
    /// Parses a quote. Returns `None` unless the length and tag are exact.
    pub fn parse(bytes: &[u8]) -> Option<Quote> {
        if bytes.len() != QUOTE_LEN || bytes[0..8] != QUOTE_TAG {
            return None;
        }
        Some(Quote {
            program_id: Pubkey::new_from_array(bytes[8..40].try_into().unwrap()),
            mint: Pubkey::new_from_array(bytes[40..72].try_into().unwrap()),
            price: u64_at(bytes, 72),
            expo: i32::from_le_bytes(bytes[80..84].try_into().unwrap()),
            reserve_usd_cents: u64_at(bytes, 84),
            volume_24h_usd_cents: u64_at(bytes, 92),
            last_trade_ts: i64_at(bytes, 100),
            observed_ts: i64_at(bytes, 108),
            decimals: bytes[116],
            risk_flags: bytes[117],
        })
    }

    pub fn to_bytes(&self) -> [u8; QUOTE_LEN] {
        let mut out = [0u8; QUOTE_LEN];
        out[0..8].copy_from_slice(&QUOTE_TAG);
        out[8..40].copy_from_slice(self.program_id.as_ref());
        out[40..72].copy_from_slice(self.mint.as_ref());
        out[72..80].copy_from_slice(&self.price.to_le_bytes());
        out[80..84].copy_from_slice(&self.expo.to_le_bytes());
        out[84..92].copy_from_slice(&self.reserve_usd_cents.to_le_bytes());
        out[92..100].copy_from_slice(&self.volume_24h_usd_cents.to_le_bytes());
        out[100..108].copy_from_slice(&self.last_trade_ts.to_le_bytes());
        out[108..116].copy_from_slice(&self.observed_ts.to_le_bytes());
        out[116] = self.decimals;
        out[117] = self.risk_flags;
        out
    }
}
