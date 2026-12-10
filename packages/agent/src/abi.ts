/**
 * Contract ABIs. Typed from the frozen SPEC signatures (parseAbi). When the contracts are
 * deployed, deployments/abi/<Name>.json (forge artifact or bare ABI array) is used at runtime
 * instead; the TypeScript types stay the SPEC ones, so a mismatch shows up as a decode error.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseAbi, type Abi } from "viem";
import { REPO_ROOT } from "./config";

const INVOICE = "(bytes32 debtor, bytes32 creditor, uint256 amount, uint64 dueDate, bytes32 refHash, bytes32 termsHash, uint256 nonce)";

export const nettErrorsAbi = parseAbi([
  "error NotPayer()",
  "error WrongPayerCount()",
  "error CapExceeded()",
  "error DailyCapExceeded()",
  "error PolicyDisabled()",
  "error PolicyExpired()",
  "error NotAllowedCounterparty()",
  "error AlreadySettled()",
  "error NotDue()",
  "error DeadlinePassed()",
  "error TooManyInvoices()",
  "error WrongTarget()",
  "error WrongSelector()",
  "error SessionRevoked()",
  "error SessionExpired()",
  "error EmptyCycle()",
  "error DuplicateInvoice()",
  "error UnknownInvoice()",
  "error TooManyParties()",
  "error UnknownBusiness()",
  "error NotBusinessAccount()",
  "error BadPolicy()",
  "error UnknownSession()",
  "error ValueNotAllowed()",
  "error BadCallData()",
  "error NotRegistered(bytes32 id)",
  "error NotAccount()",
  "error AlreadyRegistered()",
]);

const specBusinessRegistry = parseAbi([
  "function registerBusiness(bytes32 id, address account, address signer, bytes32 profileHash)",
  "function setSigner(bytes32 id, address signer)",
  "function setCounterparty(bytes32 id, bytes32 other, bool allowed)",
  "function isAllowed(bytes32 id, bytes32 other) view returns (bool)",
  "function resolve(bytes32 id) view returns (address account, address signer, bytes32 profileHash, bool active)",
  "event BusinessRegistered(bytes32 indexed id, address account, address signer)",
  "event SignerSet(bytes32 indexed id, address signer)",
  "event CounterpartySet(bytes32 indexed id, bytes32 indexed other, bool allowed)",
]);

const specInvoiceBook = parseAbi([
  `function registerInvoice(${INVOICE} inv, bytes debtorSig, bytes creditorSig) returns (bytes32 id)`,
  `function getInvoice(bytes32 id) view returns (${INVOICE})`,
  "function status(bytes32 id) view returns (uint8)",
  "event InvoiceRegistered(bytes32 indexed id, bytes32 indexed debtor, bytes32 indexed creditor, uint256 amount)",
  "event InvoiceSettled(bytes32 indexed id, bytes32 indexed cycleId)",
]);

const specClearingHouse = parseAbi([
  "function setPolicy(bytes32 business, uint128 perCap, uint128 dailyCap, uint64 validUntil)",
  "function disablePolicy(bytes32 business)",
  "function policyOf(bytes32 business) view returns ((bool enabled, uint128 perSettlementCap, uint128 dailyCap, uint64 validUntil, uint128 spentToday, uint64 dayStart))",
  "function quote(bytes32[] ids) view returns (bytes32[] parties, int256[] nets, uint256 gross, uint256 netMovement, bytes32 payer)",
  "function settle(bytes32[] ids, uint256 maxDebit, uint64 deadline) returns (bytes32 cycleId)",
  "event NettingSettled(bytes32 indexed cycleId, bytes32 indexed payer, uint256 gross, uint256 netMovement, bytes32[] ids)",
]);

const specNettAccount = parseAbi([
  "function execute(address dest, uint256 value, bytes func)",
  "function executeBatch(address[] dest, uint256[] value, bytes[] func)",
  "function owner() view returns (address)",
  "function setSessionKey(address key, address target, bytes4 selector, uint128 maxDebit, uint48 validUntil)",
  "function revokeSessionKey(address key)",
]);

const specNettAccountFactory = parseAbi([
  "function createAccount(address owner, uint256 salt) returns (address)",
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

export const INVOICE_STATUS = ["None", "Registered", "Settled"] as const;

/** Use deployments/abi/<name>.json when the contracts builder has exported it. Adds the SPEC errors either way. */
function withDeployed<T extends Abi>(name: string, spec: T): T {
  const p = resolve(REPO_ROOT, "deployments/abi", `${name}.json`);
  if (!existsSync(p)) return [...spec, ...nettErrorsAbi] as unknown as T;
  const raw = JSON.parse(readFileSync(p, "utf8"));
  const abi: Abi = Array.isArray(raw) ? raw : raw.abi;
  const have = new Set(abi.filter((x) => x.type === "error").map((x) => (x as { name: string }).name));
  return [...abi, ...nettErrorsAbi.filter((e) => !have.has(e.name))] as unknown as T;
}

export const businessRegistryAbi = withDeployed("BusinessRegistry", specBusinessRegistry);
export const invoiceBookAbi = withDeployed("InvoiceBook", specInvoiceBook);
export const clearingHouseAbi = withDeployed("ClearingHouse", specClearingHouse);
export const nettAccountAbi = withDeployed("NettAccount", specNettAccount);
export const nettAccountFactoryAbi = withDeployed("NettAccountFactory", specNettAccountFactory);

/** EIP-712 typed data for InvoiceBook (domain "Nett InvoiceBook" / "1"). */
export const invoiceTypes = {
  Invoice: [
    { name: "debtor", type: "bytes32" },
    { name: "creditor", type: "bytes32" },
    { name: "amount", type: "uint256" },
    { name: "dueDate", type: "uint64" },
    { name: "refHash", type: "bytes32" },
    { name: "termsHash", type: "bytes32" },
    { name: "nonce", type: "uint256" },
  ],
} as const;
