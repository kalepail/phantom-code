import test from "node:test";
import assert from "node:assert/strict";
import {
  Account,
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import {
  assertAllowedPhantomInvocation,
  canUseSessionKeyForInvocation,
  decodePhantomTx,
  isPhantomSessionMethod,
  isPhantomWriteMethod,
} from "../src/lib/stellar/phantom-guard.ts";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const SOURCE_ACCOUNT = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
const CONTRACT_ID = Address.contract(Buffer.alloc(32, 1)).toString();

function buildTx(functionName: string): string {
  const contract = new Contract(CONTRACT_ID);
  return new TransactionBuilder(SOURCE_ACCOUNT, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(functionName, nativeToScVal(123n, { type: "u64" })))
    .setTimeout(30)
    .build()
    .toXDR();
}

test("phantom guard accepts the current game write methods", () => {
  assert.equal(isPhantomWriteMethod("start_game"), true);
  assert.equal(isPhantomWriteMethod("commit_guess"), true);
  assert.equal(isPhantomWriteMethod("settle_game"), true);
  assert.equal(isPhantomWriteMethod("refund_abandoned"), true);
  assert.equal(isPhantomWriteMethod("resolve_round"), false);
  assert.equal(isPhantomSessionMethod("commit_guess"), true);
  assert.equal(isPhantomSessionMethod("start_game"), true);
  assert.equal(isPhantomSessionMethod("settle_game"), true);
  assert.equal(isPhantomSessionMethod("refund_abandoned"), true);
});

test("phantom guard decodes a commit_guess transaction", () => {
  const txXdr = buildTx("commit_guess");
  const decoded = decodePhantomTx(txXdr, NETWORK_PASSPHRASE);

  assert.equal(decoded.contractId, CONTRACT_ID);
  assert.equal(decoded.method, "commit_guess");
  assert.equal(decoded.authCount, 0);
});

test("phantom guard rejects unexpected contracts and methods", () => {
  assert.throws(
    () =>
      assertAllowedPhantomInvocation(
        {
          contractId: "CAXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
          method: "commit_guess",
        },
        CONTRACT_ID,
      ),
    /unexpected contract/,
  );

  assert.throws(
    () =>
      assertAllowedPhantomInvocation({ contractId: CONTRACT_ID, method: "upgrade" }, CONTRACT_ID),
    /not allowed/,
  );
});

test("session signing stays limited to the player-authorized Phantom methods", () => {
  assert.equal(
    canUseSessionKeyForInvocation({ contractId: CONTRACT_ID, method: "commit_guess" }, CONTRACT_ID),
    true,
  );
  assert.equal(
    canUseSessionKeyForInvocation({ contractId: CONTRACT_ID, method: "start_game" }, CONTRACT_ID),
    true,
  );
  assert.equal(
    canUseSessionKeyForInvocation({ contractId: CONTRACT_ID, method: "settle_game" }, CONTRACT_ID),
    true,
  );
  assert.equal(
    canUseSessionKeyForInvocation(
      { contractId: CONTRACT_ID, method: "refund_abandoned" },
      CONTRACT_ID,
    ),
    true,
  );
  assert.equal(
    canUseSessionKeyForInvocation(
      {
        contractId: "CAXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
        method: "commit_guess",
      },
      CONTRACT_ID,
    ),
    false,
  );
});
