# Nett: autonomous B2B invoice clearing on Aevum. Run `make help` for the list.
SHELL := /bin/bash
.DEFAULT_GOAL := help

AEVUM_RPC   ?= https://rpc-test.qday.info
LOCAL_RPC   ?= http://127.0.0.1:8545
# Own port, so wallets can hold it next to an existing "Localhost 8545" / anvil network
# (MetaMask refuses two networks with the same RPC URL).
FORK_PORT   ?= 8555
FORK_RPC    ?= http://127.0.0.1:$(FORK_PORT)
TUSD8       := 0x456569838f1d43009A91ebA4263147Afd7233483
# tUSD8's master minter. Only used on a local fork, where anyone can impersonate it.
TUSD8_MM    := 0x4d4b7031D35B74215bebe33F6AF6e682Ea99d0b1
# anvil's first default account (public test account, local chains only).
ANVIL_0     := 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
AMOUNT      ?= 100
# `make fork` runs under its own chain ID so wallets and signatures never mix it up with the real testnet.
FORK_CHAIN  := 440050

.PHONY: help install build test test-fork check anvil fork deploy-local deploy-fork deploy-aevum deal dev demo seed run attack revoke retry-demo status setup import

help: ## Show this list
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  \033[36mmake %-14s\033[0m %s\n", $$1, $$2}'

install: ## Fetch Solidity libs and JS packages
	git submodule update --init --recursive
	pnpm install

build: ## Compile contracts and check they are Shanghai-safe
	cd contracts && forge build
	node tools/check-shanghai.mjs contracts/out

test: ## Unit tests (local, no network)
	cd contracts && forge test --no-match-path 'test/fork/*' -vv

test-fork: ## Tests against the real tUSD8 on a local fork of Aevum (no funds needed)
	cd contracts && forge test --match-path 'test/fork/*' --fork-url $(AEVUM_RPC) -vv

check: build test test-fork ## Everything CI runs
	pnpm -r typecheck

anvil: ## Empty local chain (31337) with Aevum's EVM rules
	anvil --hardfork shanghai

fork: ## Local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
	anvil --fork-url $(AEVUM_RPC) --hardfork shanghai --chain-id $(FORK_CHAIN) --port $(FORK_PORT)

deploy-local: ## Not supported: Nett needs tUSD8 + EntryPoint v0.7; use `make fork` + `make deploy-fork`
	@echo "Nett needs the real tUSD8 and EntryPoint v0.7. Run 'make fork' and 'make deploy-fork'." && exit 1

# Deploy from a random address nobody has the key for (anvil impersonates it), not from a public
# anvil account. Otherwise the fork's contract addresses could be claimed on the real testnet by
# anyone holding that public key.
deploy-fork: ## Deploy Nett (real tUSD8, EntryPoint v0.7) to `make fork`; writes deployments/fork.json
	@test "$$(cast chain-id --rpc-url $(FORK_RPC))" = "$(FORK_CHAIN)" || (echo "This only works on 'make fork'." && exit 1)
	@DEPLOYER=$$(cast to-check-sum-address 0x$$(openssl rand -hex 20)); \
	  cast rpc anvil_setBalance $$DEPLOYER 0x8ac7230489e80000 --rpc-url $(FORK_RPC) > /dev/null && \
	  cast rpc anvil_impersonateAccount $$DEPLOYER --rpc-url $(FORK_RPC) > /dev/null && \
	  echo "Deploying from throwaway address $$DEPLOYER (no private key exists for it)" && \
	  cd contracts && DEPLOY_NAME=fork forge script script/DeployNett.s.sol --rpc-url $(FORK_RPC) --broadcast --unlocked --sender $$DEPLOYER

deploy-aevum: ## Deploy Nett to Aevum testnet; writes deployments/aevum.json. Needs ACCOUNT=<keystore name> (see README)
	@test -n "$(ACCOUNT)" || (echo "Set ACCOUNT=<name>. Create one with: cast wallet import <name> --interactive" && exit 1)
	cd contracts && forge script script/DeployNett.s.sol --rpc-url $(AEVUM_RPC) --broadcast --legacy --with-gas-price 1gwei --account $(ACCOUNT)

deal: ## `make fork` only: give TO AMOUNT tUSD8 and 10 tQDAY for gas
	@test -n "$(TO)" || (echo "Usage: make deal TO=0x... [AMOUNT=100]" && exit 1)
	@test "$$(cast chain-id --rpc-url $(FORK_RPC))" = "$(FORK_CHAIN)" || (echo "This only works on 'make fork'." && exit 1)
	@cast rpc anvil_setBalance $(TO) 0x8ac7230489e80000 --rpc-url $(FORK_RPC) > /dev/null
	@cast rpc anvil_impersonateAccount $(TUSD8_MM) --rpc-url $(FORK_RPC) > /dev/null
	@cast rpc anvil_setBalance $(TUSD8_MM) 0x56BC75E2D63100000 --rpc-url $(FORK_RPC) > /dev/null
	@cast send $(TUSD8) "configureMinter(address,uint256)" $(TUSD8_MM) 1000000000000000 --from $(TUSD8_MM) --unlocked --rpc-url $(FORK_RPC) > /dev/null
	@cast send $(TUSD8) "mint(address,uint256)" $(TO) $$(cast parse-units $(AMOUNT) 6) --from $(TUSD8_MM) --unlocked --rpc-url $(FORK_RPC) > /dev/null
	@echo "tUSD8 balance of $(TO): $$(cast call $(TUSD8) 'balanceOf(address)(uint256)' $(TO) --rpc-url $(FORK_RPC))"

dev: ## Start the web app on http://localhost:3000
	pnpm dev

# Nett agent on Aevum testnet. Needs AGENT_PK, NORTHWIND_PK, PRINTHOUSE_PK, CARGOCO_PK in the env
# (optional FUNDER_PK for gas top-ups). Every command writes runs/<utc>-<cmd>/receipt.json + audit.csv.
NETT_AGENT := pnpm --silent --filter @nett/agent nett-agent

demo: seed run ## Seed the 3-business invoice cycle, then net and settle it with one session-key UserOp

FILE ?= examples/invoices.csv

setup: ## Register businesses and policies, grant the agent's session key (no invoices)
	$(NETT_AGENT) setup

import: ## Check and register the invoices in FILE (default examples/invoices.csv); add ARGS=--dry-run to only check
	$(NETT_AGENT) import $(abspath $(FILE)) $(ARGS)

seed: ## Register businesses, grant the agent's session key, register the 3 demo invoices
	$(NETT_AGENT) seed

run: ## Find the open cycle, check it, settle it with a session-signed UserOp
	$(NETT_AGENT) run

attack: ## Show the session key cannot move tokens or exceed its cap (no funds move)
	$(NETT_AGENT) attack

revoke: ## Owner revokes the session key; the agent op signed before it is replayed and fails with SessionRevoked
	$(NETT_AGENT) revoke

retry-demo: ## Short balance -> nothing sent -> top-up -> settled -> replay refused
	$(NETT_AGENT) retry-demo

status: ## Print accounts, balances, policies and open invoices
	$(NETT_AGENT) status
