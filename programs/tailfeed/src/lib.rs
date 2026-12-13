//! Tailfeed: CoinGecko onchain prices that Solana programs can verify.
//!
//! A publisher signs CoinGecko quotes off-chain. Anyone posts a quote in a
//! transaction that first runs the Ed25519 precompile on it; `post_update`
//! checks that the precompile verified the publisher's signature over a
//! quote for this program and mint, then applies the age, ordering and move
//! guards and stores it. Consumers read the feed with their own policy
//! through [`reader::check`].

pub mod constants;
pub mod error;
pub mod instructions;
pub mod math;
pub mod message;
pub mod reader;
pub mod risk;
pub mod sigcheck;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("9V6CbyFA3p1VDvnQKFqUpVZ24DH3R2vVpxh1iTenE26y");

#[program]
pub mod tailfeed {
    use super::*;

    pub fn initialize(
        ctx: Context<Initialize>,
        publisher: Pubkey,
        guards: GuardSettings,
    ) -> Result<()> {
        instructions::initialize::handle_initialize(ctx, publisher, guards)
    }

    pub fn set_config(
        ctx: Context<SetConfig>,
        new_admin: Pubkey,
        publisher: Pubkey,
        guards: GuardSettings,
    ) -> Result<()> {
        instructions::set_config::handle_set_config(ctx, new_admin, publisher, guards)
    }

    pub fn create_feed(ctx: Context<CreateFeed>, mint: Pubkey) -> Result<()> {
        instructions::create_feed::handle_create_feed(ctx, mint)
    }

    pub fn post_update(ctx: Context<PostUpdate>) -> Result<()> {
        instructions::post_update::handle_post_update(ctx)
    }
}
