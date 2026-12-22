/**
 * Tests for circuits/commitment_equality/circuit.circom: constraint checks
 * with circom_tester, plus a check that the committed proof fixture verifies
 * against the committed verification key.
 */

const path = require("path");
const assert = require("assert");
const wasm_tester = require("circom_tester").wasm;
const { buildPoseidon } = require("circomlibjs");
const snarkjs = require("snarkjs");

const REPO_ROOT = path.join(__dirname, "..", "..");
const CIRCUIT_DIR = path.join(REPO_ROOT, "circuits", "commitment_equality");

describe("commitment_equality circuit", function () {
  this.timeout(120000);

  let circuit;
  let commit;

  before(async function () {
    circuit = await wasm_tester(path.join(CIRCUIT_DIR, "circuit.circom"), {
      include: [path.join(REPO_ROOT, "node_modules")],
    });
    const poseidon = await buildPoseidon();
    commit = (value, nonce) => poseidon.F.toString(poseidon([value, nonce]));
  });

  /** Inputs for one value under two nonces, with any field replaced. */
  function inputs(overrides = {}) {
    return {
      value: "42",
      nonce_a: "1001",
      nonce_b: "2002",
      commitment_a: commit(42n, 1001n),
      commitment_b: commit(42n, 2002n),
      ...overrides,
    };
  }

  async function assertRejected(input) {
    await assert.rejects(circuit.calculateWitness(input, true), /Assert Failed/);
  }

  it("accepts two commitments to the same value", async () => {
    const w = await circuit.calculateWitness(inputs(), true);
    await circuit.checkConstraints(w);
  });

  it("accepts the committed example input", async () => {
    const example = require(path.join(CIRCUIT_DIR, "input_example.json"));
    const w = await circuit.calculateWitness(example, true);
    await circuit.checkConstraints(w);
  });

  it("rejects when commitment_b hides a different value", async () => {
    await assertRejected(inputs({ commitment_b: commit(43n, 2002n) }));
  });

  it("rejects when commitment_a hides a different value", async () => {
    await assertRejected(inputs({ commitment_a: commit(43n, 1001n) }));
  });

  it("rejects a wrong nonce on either side", async () => {
    await assertRejected(inputs({ nonce_a: "1002" }));
    await assertRejected(inputs({ nonce_b: "2003" }));
  });

  it("rejects swapped commitments", async () => {
    await assertRejected(
      inputs({
        commitment_a: commit(42n, 2002n),
        commitment_b: commit(42n, 1001n),
      }),
    );
  });

  describe("proof fixture", () => {
    const vk = require(path.join(CIRCUIT_DIR, "setup", "verification_key.json"));
    const proof = require(path.join(CIRCUIT_DIR, "fixtures", "proof.json"));
    const signals = require(path.join(CIRCUIT_DIR, "fixtures", "public.json"));

    after(async () => {
      if (globalThis.curve_bn128) await globalThis.curve_bn128.terminate();
    });

    it("verifies", async () => {
      assert.strictEqual(await snarkjs.groth16.verify(vk, signals, proof), true);
    });

    it("does not verify with a different commitment", async () => {
      const changed = [signals[0], commit(43n, 2002n)];
      assert.strictEqual(await snarkjs.groth16.verify(vk, changed, proof), false);
    });
  });
});
