//! Token risk flags, signed in each quote from CoinGecko's token info for
//! the mint. A set bit means CoinGecko reported the risk; an "unknown" bit
//! means CoinGecko gave no answer, which is not the same as "no".

/// The mint authority is still set: the issuer can create more tokens.
pub const MINT_AUTHORITY: u8 = 1 << 0;
/// The freeze authority is still set: the issuer can freeze any holder's
/// tokens, including collateral a lender would need to sell.
pub const FREEZE_AUTHORITY: u8 = 1 << 1;
/// CoinGecko flags the token as a honeypot (it can't be sold).
pub const HONEYPOT: u8 = 1 << 2;
pub const MINT_AUTHORITY_UNKNOWN: u8 = 1 << 4;
pub const FREEZE_AUTHORITY_UNKNOWN: u8 = 1 << 5;
pub const HONEYPOT_UNKNOWN: u8 = 1 << 6;

/// Every defined bit. A quote with any other bit set is refused.
pub const ALL: u8 = MINT_AUTHORITY
    | FREEZE_AUTHORITY
    | HONEYPOT
    | MINT_AUTHORITY_UNKNOWN
    | FREEZE_AUTHORITY_UNKNOWN
    | HONEYPOT_UNKNOWN;

/// True when the flags are well formed: only defined bits, and no item
/// both reported and unknown.
pub fn valid(flags: u8) -> bool {
    flags & !ALL == 0
        && !(flags & MINT_AUTHORITY != 0 && flags & MINT_AUTHORITY_UNKNOWN != 0)
        && !(flags & FREEZE_AUTHORITY != 0 && flags & FREEZE_AUTHORITY_UNKNOWN != 0)
        && !(flags & HONEYPOT != 0 && flags & HONEYPOT_UNKNOWN != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_flags() {
        assert!(valid(0));
        assert!(valid(MINT_AUTHORITY | FREEZE_AUTHORITY_UNKNOWN | HONEYPOT));
        assert!(!valid(1 << 3));
        assert!(!valid(1 << 7));
        assert!(!valid(MINT_AUTHORITY | MINT_AUTHORITY_UNKNOWN));
    }
}
