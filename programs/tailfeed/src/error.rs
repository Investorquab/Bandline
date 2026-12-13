use anchor_lang::prelude::*;

#[error_code]
pub enum TailfeedError {
    #[msg("No Ed25519 signature check right before this instruction")]
    MissingSignatureCheck,
    #[msg("The signature check must hold exactly one signature with its data inside itself")]
    BadSignatureLayout,
    #[msg("The quote was not signed by the Tailfeed publisher")]
    UnknownPublisher,
    #[msg("The signed message is not a Tailfeed quote for this program and mint")]
    BadQuote,
    #[msg("The quote is older than the post window")]
    QuoteTooOld,
    #[msg("The quote is dated in the future")]
    QuoteFromFuture,
    #[msg("The feed already holds this quote or a newer one")]
    QuoteNotNewer,
    #[msg("The price moved more than the allowed step since the last post, inside the cooldown")]
    PriceJumped,
    #[msg("The quote carries a zero price or an exponent out of range")]
    BadPrice,
    #[msg("A guard setting is out of range")]
    BadConfig,
    #[msg("Only the program's upgrade authority can initialize it")]
    NotUpgradeAuthority,
    #[msg("The quote's token decimals differ from the feed's")]
    DecimalsChanged,
}
