use anchor_lang::prelude::*;

use crate::{constants::FEED_SEED, state::Feed};

/// Anyone may open a feed for any mint and pay its rent. It stays empty
/// until a signed quote is posted.
#[derive(Accounts)]
#[instruction(mint: Pubkey)]
pub struct CreateFeed<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Feed::INIT_SPACE, seeds = [FEED_SEED, mint.as_ref()], bump)]
    pub feed: Account<'info, Feed>,
    pub system_program: Program<'info, System>,
}

pub fn handle_create_feed(ctx: Context<CreateFeed>, mint: Pubkey) -> Result<()> {
    let f = &mut ctx.accounts.feed;
    f.mint = mint;
    f.bump = ctx.bumps.feed;
    Ok(())
}
