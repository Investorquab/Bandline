use anchor_lang::prelude::*;
use tailfeed::reader::Refusal;

#[error_code]
pub enum VaultError {
    #[msg("This token has no price posted yet")]
    FeedNeverPosted,
    #[msg("The price is older than this vault accepts")]
    FeedStale,
    #[msg("The token's pool reserve is under this vault's floor")]
    ThinLiquidity,
    #[msg("The price band is wider than this vault accepts")]
    BandTooWide,
    #[msg("The feed holds a price that can't be used")]
    BadPrice,
    #[msg("The loan is larger than the collateral allows")]
    BorrowTooLarge,
    #[msg("The numbers are too large to compute")]
    MathOverflow,
    // Added after the first three refusals were published; new codes go last
    // so existing error numbers stay the same.
    #[msg("The price is too far from its 30-minute average to lend against")]
    PriceMovingFast,
    #[msg("CoinGecko reports that the token's issuer can still mint or freeze it, or that it can't be sold")]
    TokenRisk,
}

impl From<Refusal> for VaultError {
    fn from(r: Refusal) -> Self {
        match r {
            Refusal::NeverPosted => VaultError::FeedNeverPosted,
            Refusal::Stale { .. } => VaultError::FeedStale,
            Refusal::ThinLiquidity { .. } => VaultError::ThinLiquidity,
            Refusal::BandTooWide { .. } => VaultError::BandTooWide,
            Refusal::MovingFast { .. } => VaultError::PriceMovingFast,
            Refusal::TokenRisk { .. } => VaultError::TokenRisk,
            Refusal::BadPrice => VaultError::BadPrice,
        }
    }
}
