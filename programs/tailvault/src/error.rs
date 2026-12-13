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
}

impl From<Refusal> for VaultError {
    fn from(r: Refusal) -> Self {
        match r {
            Refusal::NeverPosted => VaultError::FeedNeverPosted,
            Refusal::Stale { .. } => VaultError::FeedStale,
            Refusal::ThinLiquidity { .. } => VaultError::ThinLiquidity,
            Refusal::BandTooWide { .. } => VaultError::BandTooWide,
            Refusal::BadPrice => VaultError::BadPrice,
        }
    }
}
