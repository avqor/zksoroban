# Age Verification Circuit

This circuit proves that a person is at least 18, based on a commitment to their birthdate, without revealing the birthdate.

It proves knowledge of a `birthdate` and a nonce such that:

```text
Poseidon(birthdate, birthdate_nonce) == birthdate_commitment
AND  current_date - birthdate >= min_age_seconds
```

## Inputs

Private:

- `birthdate`: Unix timestamp in seconds
- `birthdate_nonce`: the random number used in the commitment

Public:

- `birthdate_commitment`: `Poseidon(birthdate, birthdate_nonce)`
- `current_date`: Unix timestamp in seconds
- `min_age_seconds`: always `568036800`

The public signals are in that order.

## Date Encoding

Dates are Unix timestamps in **seconds**, written as field elements. JavaScript's `Date` uses milliseconds, so divide by 1000. A birthdate given in milliseconds by mistake is treated as far in the future and rejected.

Someone born before 1970 has a negative timestamp. Add the BN254 field modulus to it, and use that same number in the commitment:

```js
const MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const seconds = BigInt(Date.UTC(1950, 5, 15) / 1000); // -616896000n
const birthdate = seconds < 0n ? seconds + MODULUS : seconds;
```

**What counts as 18.** The threshold is `18 * 365.25 * 86400 = 568036800` seconds, or 6574.5 days. Eighteen real years are 6574 or 6575 days, depending on leap years. So with midnight timestamps the proof can start working up to 12 hours before or after midnight on the birthday. If the law you follow needs the exact calendar day, this approximation isn't enough.

## The Comparison

A field has no built-in "greater than", so the circuit checks the difference instead:

```text
margin = current_date - birthdate - min_age_seconds
```

`Num2Bits(33)` then forces `margin` to fit in 33 bits:

- **Old enough:** `margin` is zero or a small positive number, so it fits.
- **Too young:** `margin` is negative. In the field it wraps around to a number of about 254 bits, which can't fit, so no proof can be made.

33 bits is about 272 years past the 18th birthday, which covers any living person.

`min_age_seconds` is public so a verifier can see which threshold was used, but the circuit also fixes it to the constant. A prover can't choose a lower one.

`circom --inspect` warns that the bits in `margin.out` are unused. That's expected: only the fact that the number fits matters, and `Num2Bits` enforces that by itself.

## Privacy Properties

The verifier learns that the committed birthdate is at least 18 years before `current_date`. They don't learn the birthdate or how far past 18 the person is.

- **The nonce must be large and random.** There are only about 40,000 possible birthdates, so with a missing or guessable nonce anyone could try them all. Use at least 128 random bits.
- **Reusing a commitment links visits together.** The commitment is public and stays the same, so two sites that see it know it's the same person.
- **Proofs with several dates can narrow it down.** If someone fails on one day and succeeds on the next, an observer can work out their birthdate.

## What the Verifier Must Check

A valid proof alone isn't enough. The contract or application also has to check:

1. **`current_date` is really the current date.** The prover supplies it, so someone could enter a date ten years from now. Compare it with the ledger's timestamp and allow only a small difference.
2. **`birthdate_commitment` comes from someone you trust.** The circuit can't tell whether a birthdate is true. An issuer who has seen the person's ID needs to have signed or published the commitment.
3. **The person showing the proof owns it.** The proof isn't tied to an account, so it can be copied. See [docs/security-model.md](../../docs/security-model.md).

`contracts/registry` checks only the proof itself, so these checks belong in your own contract or backend.

## Constraint Count

From `circom`:

```text
non-linear constraints: 276
linear constraints:     277
public inputs:          3
private inputs:         2
wires:                  556
```

Most of it is `Poseidon(2)`. The comparison adds 33 bit checks.

## Files

- `circuit.circom`: the Circom circuit
- `input_example.json`: sample input, born 2000-01-01 and checked on 2026-12-22
- `setup/circuit.zkey`: testnet-only proving key
- `setup/verification_key.json`: verifying key exported from the same setup
- `fixtures/proof.json`, `fixtures/public.json`: a passing snarkjs proof fixture for that input

## Compiling

From the repository root, install dependencies so `circomlib` is available:

```bash
npm install
cd circuits/age_verification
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

The constraint tests are in [`circuits/test/age_verification.test.js`](../test/age_verification.test.js). Run them from the repository root with `npm run test:circuits`.

## Important Note

The files in `setup/` are testnet-only reference artifacts produced by a single-contributor ceremony. They are suitable for the tests in this repository, but they are not production ceremony outputs and must not be used to back an application handling real value.
