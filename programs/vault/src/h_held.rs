//! F7: a team share held for a claim link.
//!
//! The HeldShare account's own address sits in `Vault.team[slot].wallet` until
//! the one-off key inside the link points the slot at a real wallet. Money
//! never leaves the vault for a second escrow: it is credited to the slot as
//! usual and simply cannot be paid out while the share is open.
//!
//! The link's key is random and shown once. Nothing here derives a key from a
//! wallet signature, so one leaked signature can never open another slot, and
//! the site cannot show a link again.
//!
//! Only a hash of the key is on chain until the claim: the share stores
//! keccak256(HELD_CLAIM_KEY_TAG || key), and the claim hashes its signer and
//! compares. The key first shows in a claim attempt: to the wallet asked to
//! sign it, to the RPC, and on chain for good if the attempt lands and fails
//! (docs/POST_QUANTUM.md). The claim key still signs the claim, and the new
//! wallet is inside what it signs.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::keccak;

use crate::constants::*;
use crate::ctx::*;
use crate::errors::VaultError;
use crate::events::*;
use crate::state::*;
use crate::util::*;

/// What a HeldShare stores for a claim key: keccak256(HELD_CLAIM_KEY_TAG || key).
pub fn held_claim_key_hash(key: &Pubkey) -> [u8; 32] {
    keccak::hashv(&[HELD_CLAIM_KEY_TAG, key.as_ref()]).to_bytes()
}

/// Launcher and the coin's mint keypair, BEFORE the vault exists. That order
/// is the guarantee: a share can never be registered for a coin that already
/// trades, and `init_vault` is the only thing that can put it on a team.
/// `claim_key_hash` is `held_claim_key_hash` of the link's key, made off
/// chain: the key itself never reaches this instruction.
pub fn register_held_share(
    ctx: Context<RegisterHeldShare>,
    slot: u8,
    claim_key_hash: [u8; 32],
    deadline_ts: i64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    // "The vault does not exist" is never lamports or an empty data buffer:
    // a stranger could pre-fund the address.
    require!(
        !is_ours::<Vault>(&ctx.accounts.vault.to_account_info()),
        VaultError::VaultAlreadyExists
    );
    require!((slot as usize) < MAX_TEAM, VaultError::InvalidHeldShare);
    // An empty hash, or the hash of the zero key, means no claim key was set.
    require!(
        claim_key_hash != [0u8; 32] && claim_key_hash != held_claim_key_hash(&Pubkey::default()),
        VaultError::InvalidHeldShare
    );
    let lo = now.checked_add(MIN_HELD_DEADLINE_SECS).ok_or(VaultError::MathOverflow)?;
    let hi = now.checked_add(MAX_HELD_DEADLINE_SECS).ok_or(VaultError::MathOverflow)?;
    require!(
        deadline_ts >= lo && deadline_ts <= hi,
        VaultError::InvalidHeldDeadline
    );

    let held_key = ctx.accounts.held_share.key();
    let mint = ctx.accounts.mint.key();
    let vault = ctx.accounts.vault.key();
    let hs = &mut ctx.accounts.held_share;
    hs.vault = vault;
    hs.mint = mint;
    hs.payer = ctx.accounts.payer.key();
    hs.claim_key_hash = claim_key_hash;
    hs.wallet = Pubkey::default();
    hs.slot = slot;
    hs.bump = ctx.bumps.held_share;
    hs.kind = HELD_KIND_LINK;
    hs.status = HELD_STATUS_OPEN;
    hs.deadline_ts = deadline_ts;
    hs.created_at = now;
    hs.claimed_at = 0;
    hs._reserved = [0; 64];
    emit!(HeldShareRegistered {
        mint,
        slot,
        held_share: held_key,
        claim_key_hash,
        deadline_ts,
    });
    Ok(())
}

/// The claim key points the slot at a wallet. Once, and only while the link is
/// open and inside its deadline. The wallet is part of the message the key
/// signs, so the transaction cannot be re-pointed in flight. The signer is the
/// claim key when its hash is the one the share stores.
pub fn claim_held_share(ctx: Context<ClaimHeldShare>, slot: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let held_key = ctx.accounts.held_share.key();
    let vault_key = ctx.accounts.vault.key();
    let new_wallet = ctx.accounts.new_wallet.key();
    let idx = slot as usize;
    {
        let v = &ctx.accounts.vault;
        let hs = &ctx.accounts.held_share;
        require!(idx < (v.team_len as usize).min(MAX_TEAM), VaultError::InvalidHeldShare);
        require_keys_eq!(hs.vault, vault_key, VaultError::InvalidHeldShare);
        require_keys_eq!(v.team[idx].wallet, held_key, VaultError::InvalidHeldShare);
        require!(hs.status == HELD_STATUS_OPEN, VaultError::HeldShareNotOpen);
        require!(now < hs.deadline_ts, VaultError::HeldDeadlinePassed);
        require!(
            held_claim_key_hash(&ctx.accounts.claim_key.key()) == hs.claim_key_hash,
            VaultError::WrongClaimKey
        );

        // The new wallet must pass the same rules as any team wallet. An
        // account of ours is refused outright, and the mint-keyed addresses of
        // ours are refused even when nobody has created them yet, so a
        // pre-funded address cannot slip through.
        require_keys_neq!(*ctx.accounts.new_wallet.owner, crate::ID, VaultError::InvalidTeamWallet);
        require!(
            new_wallet != Pubkey::default() && !ctx.accounts.new_wallet.executable,
            VaultError::InvalidTeam
        );
        let inbox = Pubkey::create_program_address(
            &[INBOX_SEED, v.mint.as_ref(), &[v.inbox_bump]],
            &crate::ID,
        )
        .map_err(|_| error!(VaultError::InvalidAddress))?;
        require!(
            new_wallet != inbox && new_wallet != vault_key && new_wallet != v.mint,
            VaultError::InvalidTeam
        );
        let reserved = reserved_addresses(&v.mint);
        require!(
            new_wallet != reserved.milestones && new_wallet != reserved.dev_lock,
            VaultError::InvalidTeamWallet
        );
        for h in reserved.held.iter() {
            require_keys_neq!(new_wallet, *h, VaultError::InvalidTeamWallet);
        }
        for other in 0..(v.team_len as usize).min(MAX_TEAM) {
            require!(other == idx || v.team[other].wallet != new_wallet, VaultError::InvalidTeam);
        }
    }

    let hs = &mut ctx.accounts.held_share;
    hs.wallet = new_wallet;
    hs.status = HELD_STATUS_CLAIMED;
    hs.claimed_at = now;
    let v = &mut ctx.accounts.vault;
    v.team[idx].wallet = new_wallet;
    emit!(HeldShareClaimed { mint: v.mint, slot, wallet: new_wallet });
    Ok(())
}

/// Permissionless once the deadline has passed. What the slot was credited
/// goes to buy and burn, and every later credit goes there too: the slot keeps
/// its HeldShare address for good, with its `held_expired` bit set.
pub fn expire_held_share(ctx: Context<ExpireHeldShare>, slot: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let held_key = ctx.accounts.held_share.key();
    let vault_key = ctx.accounts.vault.key();
    let idx = slot as usize;
    {
        let v = &ctx.accounts.vault;
        let hs = &ctx.accounts.held_share;
        require!(idx < (v.team_len as usize).min(MAX_TEAM), VaultError::InvalidHeldShare);
        require_keys_eq!(hs.vault, vault_key, VaultError::InvalidHeldShare);
        require_keys_eq!(v.team[idx].wallet, held_key, VaultError::InvalidHeldShare);
        require!(hs.status == HELD_STATUS_OPEN, VaultError::HeldShareNotOpen);
        require!(now >= hs.deadline_ts, VaultError::HeldShareNotExpired);
    }
    ctx.accounts.held_share.status = HELD_STATUS_EXPIRED;
    let v = &mut ctx.accounts.vault;
    let moved = v.team_owed[idx];
    v.team_owed[idx] = 0;
    v.buyback_amount = add(v.buyback_amount, moved)?;
    v.held_expired |= 1u8 << idx;
    // A move between two buckets leaves accounted() unchanged, so no transfer
    // and no solvency check are needed.
    emit!(HeldShareExpired { mint: v.mint, slot, moved });
    Ok(())
}

/// The payer takes the rent back from a share nobody is using: the launch was
/// abandoned (no vault), or the share has been claimed or has expired. While a
/// vault exists the address can never be registered again, because
/// `register_held_share` refuses a coin that already has one.
pub fn close_held_share(ctx: Context<CloseHeldShare>, slot: u8) -> Result<()> {
    let hs = &ctx.accounts.held_share;
    require!(hs.slot == slot, VaultError::InvalidHeldShare);
    let vault_exists = is_ours::<Vault>(&ctx.accounts.vault.to_account_info());
    require!(
        !vault_exists || hs.status == HELD_STATUS_CLAIMED || hs.status == HELD_STATUS_EXPIRED,
        VaultError::HeldShareNotClaimed
    );
    emit!(HeldShareClosed { mint: hs.mint, slot });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    /// The same vector is in packages/sdk/test/held.test.ts: the program and
    /// the SDK hash the same bytes in the same order.
    #[test]
    fn claim_key_hash_matches_the_sdk_vector() {
        let mut k = [0u8; 32];
        for (i, b) in k.iter_mut().enumerate() {
            *b = i as u8 + 1;
        }
        assert_eq!(HELD_CLAIM_KEY_TAG, b"bop_vault:held_claim_key:v1");
        assert_eq!(
            hex(&held_claim_key_hash(&Pubkey::new_from_array(k))),
            "95430a8012892bd95527f60ae338d0259c38988942d7719fdf5d29469ac429a4"
        );
        assert_eq!(
            hex(&held_claim_key_hash(&Pubkey::default())),
            "08ed05e80f555820de1de46d8f68933de4efc0ac6ddb36010016b692427d7452"
        );
    }

    #[test]
    fn claim_key_hash_is_tagged_and_never_the_key() {
        let a = Pubkey::new_unique();
        let b = Pubkey::new_unique();
        let ha = held_claim_key_hash(&a);
        assert_ne!(ha, a.to_bytes(), "the hash is not the key");
        assert_ne!(ha, held_claim_key_hash(&b));
        assert_ne!(ha, keccak::hash(a.as_ref()).to_bytes(), "the tag is part of it");
        assert_eq!(ha, held_claim_key_hash(&a));
    }
}
