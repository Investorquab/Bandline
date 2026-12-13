use anchor_lang::prelude::*;

use crate::{constants::CONFIG_SEED, error::TailfeedError, state::Config};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct GuardSettings {
    pub max_quote_age_secs: u32,
    pub max_move_bps: u32,
    pub move_cooldown_secs: u32,
    pub band_base_bps: u32,
    pub band_ref_trade_usd: u32,
}

impl GuardSettings {
    pub fn validate(&self) -> Result<()> {
        require!(
            (5..=3_600).contains(&self.max_quote_age_secs)
                && (100..=50_000).contains(&self.max_move_bps)
                && self.move_cooldown_secs <= 86_400
                && self.band_base_bps <= 10_000
                && self.band_ref_trade_usd > 0,
            TailfeedError::BadConfig
        );
        Ok(())
    }

    pub fn apply(&self, c: &mut Config) {
        c.max_quote_age_secs = self.max_quote_age_secs;
        c.max_move_bps = self.max_move_bps;
        c.move_cooldown_secs = self.move_cooldown_secs;
        c.band_base_bps = self.band_base_bps;
        c.band_ref_trade_usd = self.band_ref_trade_usd;
    }
}

/// Only the key that can upgrade the program may initialize it, so nobody
/// can slip in between the deploy and the first config and name their own
/// publisher.
#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ TailfeedError::NotUpgradeAuthority)]
    pub program: Program<'info, crate::program::Tailfeed>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ TailfeedError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

pub fn handle_initialize(
    ctx: Context<Initialize>,
    publisher: Pubkey,
    guards: GuardSettings,
) -> Result<()> {
    guards.validate()?;
    let c = &mut ctx.accounts.config;
    c.admin = ctx.accounts.admin.key();
    c.publisher = publisher;
    guards.apply(c);
    c.bump = ctx.bumps.config;
    Ok(())
}
