/**
 * Tests for circuits/age_verification/circuit.circom: constraint checks with
 * circom_tester, plus a check that the committed proof fixture verifies
 * against the committed verification key.
 */

const path = require("path");
const assert = require("assert");
const wasm_tester = require("circom_tester").wasm;
const { buildPoseidon } = require("circomlibjs");
const snarkjs = require("snarkjs");

const REPO_ROOT = path.join(__dirname, "..", "..");
const CIRCUIT_DIR = path.join(REPO_ROOT, "circuits", "age_verification");

const FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const MIN_AGE = 568036800n;
const NOW = BigInt(Date.UTC(2026, 11, 22) / 1000);
const NONCE = 1234567890n;

describe("age_verification circuit", function () {
  this.timeout(120000);

  let circuit;
  let commit;

  before(async function () {
    circuit = await wasm_tester(path.join(CIRCUIT_DIR, "circuit.circom"), {
      include: [path.join(REPO_ROOT, "node_modules")],
    });
    const poseidon = await buildPoseidon();
    commit = (birthdate, nonce) => poseidon.F.toString(poseidon([birthdate, nonce]));
  });

  /** Inputs with a correct commitment for `birthdate`, with any field replaced. */
  function inputs(birthdate, overrides = {}) {
    const encoded = ((birthdate % FIELD_MODULUS) + FIELD_MODULUS) % FIELD_MODULUS;
    return {
      birthdate: encoded.toString(),
      birthdate_nonce: NONCE.toString(),
      birthdate_commitment: commit(encoded, NONCE),
      current_date: NOW.toString(),
      min_age_seconds: MIN_AGE.toString(),
      ...overrides,
    };
  }

  async function assertAccepted(input) {
    const w = await circuit.calculateWitness(input, true);
    await circuit.checkConstraints(w);
  }

  async function assertRejected(input) {
    await assert.rejects(circuit.calculateWitness(input, true), /Assert Failed/);
  }

  it("accepts the committed example input", async () => {
    await assertAccepted(require(path.join(CIRCUIT_DIR, "input_example.json")));
  });

  it("accepts someone who is exactly the minimum age", async () => {
    await assertAccepted(inputs(NOW - MIN_AGE));
  });

  it("rejects someone one second too young", async () => {
    await assertRejected(inputs(NOW - MIN_AGE + 1n));
  });

  it("rejects a birthdate in the future", async () => {
    await assertRejected(inputs(NOW + 1n));
  });

  it("accepts a birthdate before 1970, encoded as a negative field element", async () => {
    await assertAccepted(inputs(BigInt(Date.UTC(1950, 5, 15) / 1000)));
  });

  it("rejects a birthdate given in milliseconds", async () => {
    await assertRejected(inputs(BigInt(Date.UTC(2000, 0, 1))));
  });

  it("rejects a birthdate that doesn't match the commitment", async () => {
    const older = BigInt(Date.UTC(1990, 0, 1) / 1000);
    const younger = BigInt(Date.UTC(2015, 0, 1) / 1000);
    await assertRejected(
      inputs(older, { birthdate_commitment: commit(younger, NONCE) }),
    );
  });

  it("rejects a wrong nonce", async () => {
    await assertRejected(inputs(0n, { birthdate_nonce: "1" }));
  });

  it("rejects a lowered minimum age", async () => {
    const tooYoung = NOW - MIN_AGE + 1n;
    await assertRejected(
      inputs(tooYoung, { min_age_seconds: (MIN_AGE - 1n).toString() }),
    );
    await assertRejected(inputs(tooYoung, { min_age_seconds: "0" }));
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

    it("does not verify with a different current_date", async () => {
      const changed = [signals[0], (BigInt(signals[1]) + 86400n).toString(), signals[2]];
      assert.strictEqual(await snarkjs.groth16.verify(vk, changed, proof), false);
    });
  });
});
