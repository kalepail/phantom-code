#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Bytes, BytesN,
    Env, String, Symbol, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ContextRuleType {
    Default,
    CallContract(Address),
    CreateContract(BytesN<32>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
pub enum Signer {
    Delegated(Address),
    External(Address, Bytes),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContextRule {
    pub context_type: ContextRuleType,
    pub id: u32,
    pub name: String,
    pub policies: Vec<Address>,
    pub signers: Vec<Signer>,
    pub valid_until: Option<u32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PhantomSessionPolicyAccountParams {
    pub phantom_contract: Address,
    pub token_contract: Address,
    pub verifier_contract: Address,
}

#[contracttype]
pub enum StorageKey {
    AccountContext(Address, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PhantomSessionPolicyError {
    NotInstalled = 3300,
    NotAllowed = 3301,
    AlreadyInstalled = 3302,
}

#[contract]
pub struct PhantomSessionPolicy;

#[contractimpl]
impl PhantomSessionPolicy {
    pub fn can_enforce(
        e: Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        rule: ContextRule,
        smart_account: Address,
    ) -> bool {
        let Some(config) = get_config_internal(&e, &smart_account, rule.id) else {
            return false;
        };

        if !all_rule_signers_authenticated(&rule, &authenticated_signers) {
            return false;
        }

        is_allowed_context(&e, &context, &config)
    }

    pub fn enforce(
        e: Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        let config = get_config_internal(&e, &smart_account, rule.id)
            .unwrap_or_else(|| panic_with_error!(&e, PhantomSessionPolicyError::NotInstalled));

        if !all_rule_signers_authenticated(&rule, &authenticated_signers)
            || !is_allowed_context(&e, &context, &config)
        {
            panic_with_error!(&e, PhantomSessionPolicyError::NotAllowed);
        }
    }

    pub fn install(
        e: Env,
        params: PhantomSessionPolicyAccountParams,
        rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        let key = StorageKey::AccountContext(smart_account, rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(&e, PhantomSessionPolicyError::AlreadyInstalled);
        }
        e.storage().persistent().set(&key, &params);
    }

    pub fn uninstall(e: Env, rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = StorageKey::AccountContext(smart_account, rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(&e, PhantomSessionPolicyError::NotInstalled);
        }
        e.storage().persistent().remove(&key);
    }

    pub fn get_account_params(
        e: Env,
        smart_account: Address,
        context_rule_id: u32,
    ) -> Option<PhantomSessionPolicyAccountParams> {
        get_config_internal(&e, &smart_account, context_rule_id)
    }
}

fn get_config_internal(
    e: &Env,
    smart_account: &Address,
    context_rule_id: u32,
) -> Option<PhantomSessionPolicyAccountParams> {
    e.storage()
        .persistent()
        .get(&StorageKey::AccountContext(smart_account.clone(), context_rule_id))
}

fn all_rule_signers_authenticated(rule: &ContextRule, authenticated_signers: &Vec<Signer>) -> bool {
    if rule.signers.is_empty() || rule.signers.len() != authenticated_signers.len() {
        return false;
    }

    for signer in rule.signers.iter() {
        if !authenticated_signers.contains(signer) {
            return false;
        }
    }

    true
}

fn is_allowed_context(
    e: &Env,
    context: &Context,
    config: &PhantomSessionPolicyAccountParams,
) -> bool {
    match context {
        Context::Contract(ContractContext {
            contract,
            fn_name,
            ..
        }) => {
            if contract == &config.phantom_contract {
                return matches_symbol(e, fn_name, "start_game")
                    || matches_symbol(e, fn_name, "commit_guess")
                    || matches_symbol(e, fn_name, "settle_game")
                    || matches_symbol(e, fn_name, "refund_abandoned");
            }

            if contract == &config.token_contract {
                return matches_symbol(e, fn_name, "burn") || matches_symbol(e, fn_name, "mint");
            }

            if contract == &config.verifier_contract {
                return matches_symbol(e, fn_name, "verify_proof");
            }

            false
        }
        _ => false,
    }
}

fn matches_symbol(e: &Env, actual: &Symbol, expected: &str) -> bool {
    actual == &Symbol::new(e, expected)
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{auth::ContractContext, testutils::Address as _, vec, Env, Val};

    fn allowed_params(e: &Env) -> PhantomSessionPolicyAccountParams {
        PhantomSessionPolicyAccountParams {
            phantom_contract: Address::generate(e),
            token_contract: Address::generate(e),
            verifier_contract: Address::generate(e),
        }
    }

    fn session_rule(e: &Env) -> ContextRule {
        ContextRule {
            context_type: ContextRuleType::Default,
            id: 7,
            name: String::from_str(e, "Session Key"),
            policies: Vec::new(e),
            signers: vec![e, Signer::Delegated(Address::generate(e))],
            valid_until: None,
        }
    }

    fn contract_context(e: &Env, contract: &Address, fn_name: &str) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(e, fn_name),
            args: Vec::<Val>::new(e),
        })
    }

    #[test]
    fn policy_allows_supported_root_and_downstream_calls() {
        let e = Env::default();
        e.mock_all_auths();
        let policy_id = e.register(PhantomSessionPolicy, ());
        let client = PhantomSessionPolicyClient::new(&e, &policy_id);
        let smart_account = Address::generate(&e);
        let params = allowed_params(&e);
        let rule = session_rule(&e);
        let authenticated = rule.signers.clone();

        client.install(&params, &rule, &smart_account);

        assert!(client.can_enforce(
            &contract_context(&e, &params.phantom_contract, "start_game"),
            &authenticated,
            &rule,
            &smart_account
        ));
        assert!(client.can_enforce(
            &contract_context(&e, &params.phantom_contract, "commit_guess"),
            &authenticated,
            &rule,
            &smart_account
        ));
        assert!(client.can_enforce(
            &contract_context(&e, &params.phantom_contract, "settle_game"),
            &authenticated,
            &rule,
            &smart_account
        ));
        assert!(client.can_enforce(
            &contract_context(&e, &params.phantom_contract, "refund_abandoned"),
            &authenticated,
            &rule,
            &smart_account
        ));
        assert!(client.can_enforce(
            &contract_context(&e, &params.token_contract, "burn"),
            &authenticated,
            &rule,
            &smart_account
        ));
        assert!(client.can_enforce(
            &contract_context(&e, &params.token_contract, "mint"),
            &authenticated,
            &rule,
            &smart_account
        ));
        assert!(client.can_enforce(
            &contract_context(&e, &params.verifier_contract, "verify_proof"),
            &authenticated,
            &rule,
            &smart_account
        ));
    }

    #[test]
    fn policy_rejects_wrong_contracts_functions_and_missing_signer() {
        let e = Env::default();
        e.mock_all_auths();
        let policy_id = e.register(PhantomSessionPolicy, ());
        let client = PhantomSessionPolicyClient::new(&e, &policy_id);
        let smart_account = Address::generate(&e);
        let params = allowed_params(&e);
        let rule = session_rule(&e);

        client.install(&params, &rule, &smart_account);

        assert!(!client.can_enforce(
            &contract_context(&e, &Address::generate(&e), "start_game"),
            &rule.signers.clone(),
            &rule,
            &smart_account
        ));
        assert!(!client.can_enforce(
            &contract_context(&e, &params.phantom_contract, "upgrade"),
            &rule.signers.clone(),
            &rule,
            &smart_account
        ));
        assert!(!client.can_enforce(
            &contract_context(&e, &params.token_contract, "transfer"),
            &rule.signers.clone(),
            &rule,
            &smart_account
        ));
        assert!(!client.can_enforce(
            &contract_context(&e, &params.verifier_contract, "get_vk_hash"),
            &rule.signers.clone(),
            &rule,
            &smart_account
        ));
        assert!(!client.can_enforce(
            &contract_context(&e, &params.phantom_contract, "start_game"),
            &Vec::new(&e),
            &rule,
            &smart_account
        ));

        let wrong_signers = vec![&e, Signer::Delegated(Address::generate(&e))];
        assert!(!client.can_enforce(
            &contract_context(&e, &params.phantom_contract, "start_game"),
            &wrong_signers,
            &rule,
            &smart_account
        ));
    }

    #[test]
    fn uninstall_removes_config() {
        let e = Env::default();
        e.mock_all_auths();
        let policy_id = e.register(PhantomSessionPolicy, ());
        let client = PhantomSessionPolicyClient::new(&e, &policy_id);
        let smart_account = Address::generate(&e);
        let params = allowed_params(&e);
        let rule = session_rule(&e);

        client.install(&params, &rule, &smart_account);
        assert_eq!(client.get_account_params(&smart_account, &rule.id), Some(params.clone()));

        client.uninstall(&rule, &smart_account);
        assert_eq!(client.get_account_params(&smart_account, &rule.id), None);
    }
}
