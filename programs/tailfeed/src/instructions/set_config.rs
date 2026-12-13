use anchor_lang::prelude::*;

use crate::{constants::CONFIG_SEED, instructions::GuardSettings, state::Config};

#[derive(Accounts)]
pub struct SetConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
}

pub fn handle_set_config(
    ctx: Context<SetConfig>,
    new_admin: Pubkey,
    publisher: Pubkey,
    guards: GuardSettings,
) -> Result<()> {
    guards.validate()?;
    let c = &mut ctx.accounts.config;
    c.admin = new_admin;
    c.publisher = publisher;
    guards.apply(c);
    emit!(ConfigChanged {
        admin: new_admin,
        publisher
    });
    Ok(())
}

#[event]
pub struct ConfigChanged {
    pub admin: Pubkey,
    pub publisher: Pubkey,
}
