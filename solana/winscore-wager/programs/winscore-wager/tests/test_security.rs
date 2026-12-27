//! Runs the compiled program in a local SVM. Build it first: `anchor build`.
//! WAGER_PROGRAM_SO points the suite at another binary.

use anchor_lang::prelude::{Clock, Pubkey};
use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use anchor_spl::associated_token::{self, get_associated_token_address};
use anchor_spl::token;
use litesvm::LiteSVM;
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_message::{Instruction, Message};
use solana_transaction::Transaction;
use winscore_wager::constants::*;
use winscore_wager::error::WagerError;
use winscore_wager::state::*;
use winscore_wager::{accounts, instruction};

const GROUP: [u8; 16] = [1; 16];
const ROUND: [u8; 16] = [2; 16];
const NOW: i64 = 1_800_000_000;
const CLOSES_AT: i64 = NOW + 1_000;
const STAKE: u64 = 1_000_000;
const SYSTEM: Pubkey = Pubkey::new_from_array([0; 32]);

struct Env {
    svm: LiteSVM,
    mint: Pubkey,
    round: Pubkey,
    vault: Pubkey,
    settler: Pubkey,
}

fn token_account_data(mint: &Pubkey, owner: &Pubkey, amount: u64) -> Vec<u8> {
    let mut data = vec![0u8; 165];
    data[..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(owner.as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1; // initialized
    data
}

impl Env {
    fn new() -> Self {
        let path = std::env::var("WAGER_PROGRAM_SO").unwrap_or_else(|_| {
            concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/winscore_wager.so").into()
        });
        // Signatures are not verified so tests can act as ROUND_AUTHORITY. The
        // program still sees who is marked as signer, which is what it checks.
        let mut svm = LiteSVM::new()
            .with_sigverify(false)
            .with_transaction_history(0);
        svm.add_program_from_file(winscore_wager::id(), path)
            .expect("run `anchor build` first");
        let mut clock: Clock = svm.get_sysvar();
        clock.unix_timestamp = NOW;
        svm.set_sysvar(&clock);

        let mint = Pubkey::new_unique();
        let mut data = vec![0u8; 82];
        data[44] = 6; // decimals
        data[45] = 1; // initialized
        let (round, _) = Pubkey::find_program_address(
            &[WAGER_ROUND_SEED, &[PROGRAM_VERSION], &GROUP, &ROUND],
            &winscore_wager::id(),
        );
        let mut env = Env {
            svm,
            mint,
            round,
            vault: get_associated_token_address(&round, &mint),
            settler: Pubkey::new_unique(),
        };
        env.put(mint, data, token::ID);
        env.fund(ROUND_AUTHORITY);
        env
    }

    fn put(&mut self, key: Pubkey, data: Vec<u8>, owner: Pubkey) {
        let account = Account { lamports: 10_000_000, data, owner, executable: false, rent_epoch: 0 };
        self.svm.set_account(key, account).unwrap();
    }

    fn put_tokens(&mut self, key: Pubkey, owner: Pubkey, amount: u64) {
        let data = token_account_data(&self.mint, &owner, amount);
        self.put(key, data, token::ID);
    }

    fn fund(&mut self, key: Pubkey) {
        self.svm.airdrop(&key, 1_000_000_000).unwrap();
    }

    fn balance(&self, key: &Pubkey) -> u64 {
        let data = self.svm.get_account(key).unwrap().data;
        u64::from_le_bytes(data[64..72].try_into().unwrap())
    }

    fn round(&self) -> WagerRound {
        let data = self.svm.get_account(&self.round).unwrap().data;
        WagerRound::try_deserialize(&mut data.as_slice()).unwrap()
    }

    fn send(
        &mut self,
        payer: Pubkey,
        accounts: impl ToAccountMetas,
        data: impl InstructionData,
    ) -> Result<(), String> {
        let ix = Instruction {
            program_id: winscore_wager::id(),
            accounts: accounts.to_account_metas(None),
            data: data.data(),
        };
        let blockhash = self.svm.latest_blockhash();
        let message = Message::new_with_blockhash(&[ix], Some(&payer), &blockhash);
        let tx = Transaction::new_unsigned(message);
        self.svm
            .send_transaction(tx)
            .map(|_| ())
            .map_err(|e| format!("{:?} {:?}", e.err, e.meta.logs))
    }

    fn init_as(&mut self, authority: Pubkey, stake: u64) -> Result<(), String> {
        let accounts = accounts::InitializeWagerRound {
            authority,
            wager_round: self.round,
            approved_mint: self.mint,
            vault: self.vault,
            rent_recipient_a: authority,
            rent_recipient_b: authority,
            system_program: SYSTEM,
            token_program: token::ID,
            associated_token_program: associated_token::ID,
        };
        let args = instruction::InitializeWagerRound {
            group_id: GROUP,
            round_id: ROUND,
            closes_at: CLOSES_AT,
            refund_timeout: 172_800,
            max_participants: 1000,
            max_total_stake: 1_000_000_000_000,
            settlement_authority: self.settler,
            stake_base_units: stake,
        };
        self.send(authority, accounts, args)
    }

    fn init(&mut self) {
        self.init_as(ROUND_AUTHORITY, STAKE).unwrap();
    }

    fn entry(&self, entrant: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(
            &[ENTRY_SEED, self.round.as_ref(), entrant.as_ref()],
            &winscore_wager::id(),
        )
        .0
    }

    /// Fund a new player and deposit `stake`, co-signed by the authority.
    fn enter(&mut self, stake: u64) -> (Pubkey, Result<(), String>) {
        self.enter_with(stake, ROUND_AUTHORITY, true)
    }

    fn enter_with(
        &mut self,
        stake: u64,
        authority: Pubkey,
        authority_signs: bool,
    ) -> (Pubkey, Result<(), String>) {
        let entrant = Pubkey::new_unique();
        self.fund(entrant);
        let ata = get_associated_token_address(&entrant, &self.mint);
        self.put_tokens(ata, entrant, 10 * STAKE);
        let accounts = accounts::Enter {
            entrant,
            wager_round: self.round,
            entry: self.entry(&entrant),
            entrant_token_account: ata,
            vault: self.vault,
            approved_mint: self.mint,
            token_program: token::ID,
            system_program: SYSTEM,
            authority,
        };
        let args = instruction::Enter {
            stake_base_units: stake,
            pick_commitment: [3; 32],
            intent_hash: [4; 32],
        };
        let mut metas = accounts.to_account_metas(None);
        metas.last_mut().unwrap().is_signer = authority_signs;
        let result = self.send(entrant, metas, args);
        (entrant, result)
    }

    /// Anyone can send tokens to the vault.
    fn donate(&mut self, amount: u64) {
        let total = self.balance(&self.vault.clone()) + amount;
        self.put_tokens(self.vault, self.round, total);
    }

    fn lock(&mut self) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp = CLOSES_AT;
        self.svm.set_sysvar(&clock);
        let accounts = accounts::Lock { wager_round: self.round };
        self.send(ROUND_AUTHORITY, accounts, instruction::Lock {}).unwrap();
    }

    fn settle(&mut self, vault: Pubkey, winner: &Pubkey, total: u64) -> Result<(), String> {
        self.fund(self.settler);
        let mut leaf = Sha256::new();
        leaf.update(b"winscore-wager-claim-v1");
        leaf.update(self.round.as_ref());
        leaf.update(winner.as_ref());
        leaf.update(total.to_le_bytes());
        let accounts = accounts::Settle {
            settlement_authority: self.settler,
            wager_round: self.round,
            vault,
        };
        let args = instruction::Settle {
            manifest_hash: [5; 32],
            merkle_root: leaf.finalize().into(),
            winner_count: 1,
            total_distributable: total,
        };
        self.send(self.settler, accounts, args)
    }

    fn claim(&mut self, winner: Pubkey, amount: u64) -> Result<(), String> {
        let (claim, _) = Pubkey::find_program_address(
            &[CLAIM_SEED, self.round.as_ref(), winner.as_ref()],
            &winscore_wager::id(),
        );
        let accounts = accounts::ClaimReward {
            winner,
            wager_round: self.round,
            claim,
            vault: self.vault,
            winner_token_account: get_associated_token_address(&winner, &self.mint),
            token_program: token::ID,
            system_program: SYSTEM,
        };
        self.send(winner, accounts, instruction::Claim { amount, proof: vec![] })
    }

    fn close(&mut self, caller: Pubkey, a: Pubkey, b: Pubkey) -> Result<(), String> {
        let accounts = accounts::Close {
            caller,
            wager_round: self.round,
            rent_recipient_a: a,
            rent_recipient_b: b,
            vault: self.vault,
            token_program: token::ID,
        };
        self.send(caller, accounts, instruction::Close {})
    }
}

fn assert_error(result: Result<(), String>, expected: WagerError) {
    let code = u32::from(expected);
    let err = result.expect_err("the program accepted the instruction");
    assert!(err.contains(&format!("Custom({code})")), "expected {code}, got {err}");
}

#[test]
fn only_the_round_authority_can_initialize() {
    let mut env = Env::new();
    let stranger = Pubkey::new_unique();
    env.fund(stranger);
    assert_error(env.init_as(stranger, STAKE), WagerError::InvalidAuthority);

    env.init();
    let round = env.round();
    assert_eq!(round.authority, ROUND_AUTHORITY);
    assert_eq!(round.settlement_authority, env.settler);
    assert_eq!(round.stake_base_units, STAKE);
}

#[test]
fn initialize_rejects_an_unusable_stake() {
    let mut env = Env::new();
    for stake in [0, u64::MAX] {
        assert_error(env.init_as(ROUND_AUTHORITY, stake), WagerError::InvalidStakeAmount);
    }
}

#[test]
fn a_vault_created_in_advance_does_not_block_initialize() {
    let mut env = Env::new();
    env.put_tokens(env.vault, env.round, 7);
    env.init();
    env.enter(STAKE).1.unwrap();
    assert_eq!(env.balance(&env.vault), STAKE + 7);
}

#[test]
fn enter_requires_the_exact_stake() {
    let mut env = Env::new();
    env.init();
    for stake in [0, 1, STAKE - 1, STAKE + 1] {
        assert_error(env.enter(stake).1, WagerError::InvalidStakeAmount);
    }
    env.enter(STAKE).1.unwrap();
    assert_eq!(env.round().pot_total, STAKE);
    assert_eq!(env.round().participant_count, 1);
}

#[test]
fn enter_requires_the_round_authority_signature() {
    let mut env = Env::new();
    env.init();

    let unsigned = env.enter_with(STAKE, ROUND_AUTHORITY, false).1;
    assert!(unsigned.unwrap_err().contains("AccountNotSigner"));
    let stranger = Pubkey::new_unique();
    assert_error(env.enter_with(STAKE, stranger, true).1, WagerError::InvalidAuthority);
    assert_eq!(env.round().pot_total, 0);

    env.enter(STAKE).1.unwrap();
}

#[test]
fn a_donation_does_not_block_settlement_or_change_the_award() {
    let mut env = Env::new();
    env.init();
    let (winner, entered) = env.enter(STAKE);
    entered.unwrap();
    env.enter(STAKE).1.unwrap();
    env.donate(1);
    env.lock();

    assert_error(
        env.settle(env.vault, &winner, 2 * STAKE + 1),
        WagerError::DistributableMismatch,
    );
    env.settle(env.vault, &winner, 2 * STAKE).unwrap();
    assert!(env.claim(winner, 2 * STAKE + 1).is_err());
    env.claim(winner, 2 * STAKE).unwrap();
    assert_eq!(env.balance(&env.vault), 1);
}

#[test]
fn settle_only_accepts_the_rounds_own_vault() {
    let mut env = Env::new();
    env.init();
    let (winner, entered) = env.enter(STAKE);
    entered.unwrap();
    env.lock();

    let other = Pubkey::new_unique();
    env.put_tokens(other, winner, STAKE);
    assert!(env.settle(other, &winner, STAKE).is_err());
    env.settle(env.vault, &winner, STAKE).unwrap();
}

#[test]
fn close_returns_rent_only_to_the_recorded_recipients() {
    let mut env = Env::new();
    env.init();
    let (winner, entered) = env.enter(STAKE);
    entered.unwrap();
    env.lock();
    env.settle(env.vault, &winner, STAKE).unwrap();
    env.claim(winner, STAKE).unwrap();

    let thief = Pubkey::new_unique();
    env.fund(thief);
    for (a, b) in [(thief, thief), (ROUND_AUTHORITY, thief), (thief, ROUND_AUTHORITY)] {
        assert_error(env.close(thief, a, b), WagerError::InvalidRentRecipient);
    }
    env.close(thief, ROUND_AUTHORITY, ROUND_AUTHORITY).unwrap();
}
