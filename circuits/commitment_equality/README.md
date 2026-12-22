# Commitment Equality Circuit

This circuit proves that two public commitments hide the same private value, without revealing the value.

It proves knowledge of a `value` and two nonces such that:

```text
Poseidon(value, nonce_a) == commitment_a
AND  Poseidon(value, nonce_b) == commitment_b
```

## Inputs

Private:

- `value`: the value inside both commitments
- `nonce_a`: the random number used for the first commitment
- `nonce_b`: the random number used for the second commitment

Public:

- `commitment_a`: `Poseidon(value, nonce_a)`
- `commitment_b`: `Poseidon(value, nonce_b)`

The public signals are in that order.

## How It Works

Both hashes take the same `value` signal, so there is no way to use a different value on each side. Each result is constrained to equal its public commitment. If either one doesn't match, no proof can be made.

## Privacy Model

The verifier learns that both commitments hide the same value, and nothing else about the value or the nonces.

- **The link becomes public.** That is the purpose of the proof. Anyone who sees it knows the two commitments belong together, so only publish it where that is acceptable.
- **Nonces must be large and random.** Use at least 128 random bits for each. If a nonce can be guessed and the value is something like a birthdate or an ID number, someone can try every option until the hash matches.
- **Use a different nonce for each commitment.** The circuit doesn't enforce this. With equal nonces the two commitments are identical, which already shows they match without any proof. An application that needs two distinct commitments should reject `commitment_a == commitment_b`.
- **The proof doesn't say where the commitments came from.** The verifier must check that both are ones it trusts, for example one from a credential issuer and one from its own records. Otherwise a prover can make up both.
- **The proof isn't tied to whoever submits it.** Someone who copies it can present it again. See [docs/security-model.md](../../docs/security-model.md).

## Use Cases

**1. Linking a credential to a membership.** An issuer gives Alice a credential containing `Poseidon(identity, nonce_a)`. Separately, a community has `Poseidon(identity, nonce_b)` on its member list. Alice proves both are about the same identity, so the community accepts her credential without learning who she is.

**2. Moving to a new commitment without revealing the old one.** Bob committed to an account number in one application and wants to use it in a second one. Reusing the same commitment would let anyone follow him between the two. Instead he makes a fresh commitment with a new nonce and shows this proof only to the party that needs to know they match.

## Constraint Count

From `circom`:

```text
non-linear constraints: 486
linear constraints:     548
public inputs:          2
private inputs:         3
wires:                  1038
```

Almost all of it is the two `Poseidon(2)` hashes.

## Files

- `circuit.circom`: the Circom circuit
- `input_example.json`: sample input with one value under two nonces
- `setup/circuit.zkey`: testnet-only proving key
- `setup/verification_key.json`: verifying key exported from the same setup
- `fixtures/proof.json`, `fixtures/public.json`: a passing snarkjs proof fixture for that input

## Compiling

From the repository root, install dependencies so `circomlib` is available:

```bash
npm install
cd circuits/commitment_equality
```

Compile the circuit:

```bash
mkdir -p build
circom circuit.circom --r1cs --wasm --sym -o build -l ../../node_modules
```

## Trusted Setup

A power-12 powers-of-tau ceremony is sufficient.

```bash
SNARKJS=../../node_modules/.bin/snarkjs

$SNARKJS powersoftau new bn128 12 setup/pot12_0000.ptau -v
$SNARKJS powersoftau contribute setup/pot12_0000.ptau setup/pot12_0001.ptau --name="first" -v
$SNARKJS powersoftau prepare phase2 setup/pot12_0001.ptau setup/pot12_final.ptau -v

$SNARKJS groth16 setup build/circuit.r1cs setup/pot12_final.ptau setup/circuit_0000.zkey
$SNARKJS zkey contribute setup/circuit_0000.zkey setup/circuit.zkey --name="first contribution" -v
$SNARKJS zkey export verificationkey setup/circuit.zkey setup/verification_key.json
```

## Generating and Verifying a Proof

```bash
$SNARKJS groth16 fullprove input_example.json build/circuit_js/circuit.wasm setup/circuit.zkey fixtures/proof.json fixtures/public.json
$SNARKJS groth16 verify setup/verification_key.json fixtures/public.json fixtures/proof.json
```

The constraint tests are in [`circuits/test/commitment_equality.test.js`](../test/commitment_equality.test.js). Run them from the repository root with `npm run test:circuits`.

## Important Note

The files in `setup/` are testnet-only reference artifacts produced by a single-contributor ceremony. They are suitable for the tests in this repository, but they are not production ceremony outputs and must not be used to back an application handling real value.
