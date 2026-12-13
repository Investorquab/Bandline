//! Reads the Ed25519 signature check that must sit right before
//! `post_update` in the same transaction, and returns the signer and the
//! signed message.
//!
//! The Ed25519 precompile has already verified the signature when this code
//! runs (a failed check fails the whole transaction). What it does not check
//! is *which* bytes were verified: each offset can point into any instruction
//! of the transaction. So we accept only one signature whose public key,
//! signature and message all live inside the precompile instruction itself
//! (instruction index `u16::MAX`), and we read them from there.

use anchor_lang::prelude::*;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

use crate::error::TailfeedError;

/// Header of the Ed25519 instruction: count (u8), padding (u8).
const HEADER_LEN: usize = 2;
/// One entry of seven little-endian u16 values.
const OFFSETS_LEN: usize = 14;
const PUBKEY_LEN: usize = 32;
const SIGNATURE_LEN: usize = 64;
const THIS_INSTRUCTION: u16 = u16::MAX;

pub struct Signed {
    pub signer: Pubkey,
    pub message: Vec<u8>,
}

fn u16_at(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?))
}

/// Parses Ed25519 precompile instruction data. Public for tests and for
/// off-chain tools that want the same rules.
pub fn parse_ed25519_data(data: &[u8]) -> Option<Signed> {
    if data.len() < HEADER_LEN + OFFSETS_LEN || data[0] != 1 {
        return None;
    }
    let o = HEADER_LEN;
    let sig_off = u16_at(data, o)? as usize;
    let sig_ix = u16_at(data, o + 2)?;
    let pk_off = u16_at(data, o + 4)? as usize;
    let pk_ix = u16_at(data, o + 6)?;
    let msg_off = u16_at(data, o + 8)? as usize;
    let msg_len = u16_at(data, o + 10)? as usize;
    let msg_ix = u16_at(data, o + 12)?;
    if sig_ix != THIS_INSTRUCTION || pk_ix != THIS_INSTRUCTION || msg_ix != THIS_INSTRUCTION {
        return None;
    }
    // The signature itself must be inside the data too, though we don't read it.
    data.get(sig_off..sig_off.checked_add(SIGNATURE_LEN)?)?;
    let pk = data.get(pk_off..pk_off.checked_add(PUBKEY_LEN)?)?;
    let msg = data.get(msg_off..msg_off.checked_add(msg_len)?)?;
    Some(Signed {
        signer: Pubkey::new_from_array(pk.try_into().ok()?),
        message: msg.to_vec(),
    })
}

/// Loads the instruction just before the current one and returns what it
/// verified.
pub fn previous_ed25519(instructions_sysvar: &AccountInfo) -> Result<Signed> {
    let current = load_current_index_checked(instructions_sysvar)? as usize;
    require!(current > 0, TailfeedError::MissingSignatureCheck);
    let ix = load_instruction_at_checked(current - 1, instructions_sysvar)?;
    require_keys_eq!(
        ix.program_id,
        solana_sdk_ids::ed25519_program::ID,
        TailfeedError::MissingSignatureCheck
    );
    parse_ed25519_data(&ix.data).ok_or_else(|| error!(TailfeedError::BadSignatureLayout))
}
