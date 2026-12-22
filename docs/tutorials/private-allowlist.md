# Tutorial: Build a Private Allowlist

In this tutorial you build a members-only gate. A member proves "I'm on the list" and gets in, without saying which member they are.

You will:

1. Give each member a secret identity
2. Put everyone in a Merkle tree and publish only its root
3. Have one member, Bob, prove he is in the tree
4. Check the proof with a contract on Stellar Testnet
5. Let him into a pretend app

If you haven't made a proof before, start with [Verify Your First ZK Proof](../tutorial-first-proof.md). For background, see the [ZK primer](../zk-primer.md).

> **This is for learning, not production.** The circuit's setup files are for Testnet only, and [Limits](#limits-of-this-design) explains what a real app needs to add.

## How It Works

The organiser hashes each member's secret into a *leaf*, then hashes the leaves together in pairs until one value is left: the *root*. The root stands for the whole list but reveals nobody on it.

```text
                 root          <- public
               /      \
             ...      ...
            /   \
       H(alice)  H(bob)        <- built from private leaves
```

To prove membership, Bob shows that his leaf, combined with the hashes beside his path, leads to the public root. The `merkle_inclusion` circuit does this inside a zero-knowledge proof, so his leaf and his position stay hidden.

| Part | Where it lives |
|---|---|
| Circuit | [`circuits/merkle_inclusion/circuit.circom`](../../circuits/merkle_inclusion/circuit.circom), a tree of depth 20 |
| Hashing | `poseidon` in [`sdk/src/poseidon.ts`](../../sdk/src/poseidon.ts) |
| Proof encoding | `formatProof` and `formatVerifyingKey` in [`sdk/src/proof.ts`](../../sdk/src/proof.ts) |
| On-chain check | `register_circuit` and `verify_proof` in [`contracts/registry/src/lib.rs`](../../contracts/registry/src/lib.rs) |
| Calling it | `verifyViaRegistry` in [`sdk/src/verify.ts`](../../sdk/src/verify.ts) |

## Prerequisites

- Node.js 22 or later
- [circom 2](https://docs.circom.io/getting-started/installation/)
- Rust, with the WebAssembly target: `rustup target add wasm32v1-none`
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli): `cargo install --locked stellar-cli`

Run everything from the repository root, in the same terminal. The code was tested with circom 2.2.3, snarkjs 0.7.6 and Stellar CLI 25.2.0. Roots and contract IDs will be different for you, because the secrets are random.

## Step 1: Set Up

Install dependencies, build the SDK and compile the circuit:

```bash
npm install
npm run build --workspace=sdk
```

```bash
cd circuits/merkle_inclusion
mkdir -p build
circom circuit.circom --r1cs --wasm --sym -o build -l ../../node_modules
cd ../..
mkdir -p allowlist
```

circom ends with `Everything went okay`.

The `allowlist` folder will hold secrets. Don't commit it.

## Step 2: Create the Identities

Each member gets a random secret, and their leaf is `Poseidon(secret)`:

```bash
cat > allowlist/1-identities.cjs <<'EOF'
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const { poseidon } = require("../sdk/dist/cjs/index.js");

const members = ["alice", "bob", "carol"].map((name) => {
  const secret = BigInt(`0x${randomBytes(31).toString("hex")}`);
  return { name, secret: secret.toString(), leaf: poseidon([secret]).toString() };
});

fs.writeFileSync("allowlist/members.json", JSON.stringify(members, null, 2));
console.log(`created ${members.length} identities`);
EOF
```

```bash
node allowlist/1-identities.cjs
```

```text
created 3 identities
```

One script makes all three to keep this short. In a real app each member makes their own secret and sends the organiser only the leaf, over a private channel.

**Leaves have to stay private too.** This circuit proves that you know a *leaf* in the tree. It doesn't ask for the secret behind it, so anyone who gets hold of Bob's leaf and path can prove membership as Bob.

## Step 3: Build the Tree

The circuit has a fixed depth of 20, but storing about a million slots for three members would be wasteful. This helper works out the hash of an empty subtree once per level and uses it wherever nobody is:

```bash
cat > allowlist/tree.cjs <<'EOF'
const { poseidon } = require("../sdk/dist/cjs/index.js");

const DEPTH = 20; // must match MerkleInclusion(20)

// zeros[i] is the hash of an empty subtree of height i.
const zeros = [0n];
for (let i = 0; i < DEPTH; i++) zeros.push(poseidon([zeros[i], zeros[i]]));

// Members go in even slots. Every odd slot stays empty.
function buildLevels(leaves) {
  let level = leaves.flatMap((leaf) => [leaf, 0n]);
  const levels = [level];
  for (let i = 0; i < DEPTH; i++) {
    const next = [];
    for (let j = 0; j < level.length; j += 2) {
      next.push(poseidon([level[j], level[j + 1] ?? zeros[i]]));
    }
    levels.push((level = next));
  }
  return levels;
}

function getRoot(leaves) {
  return buildLevels(leaves)[DEPTH][0];
}

function getPath(leaves, member) {
  const levels = buildLevels(leaves);
  const pathElements = [];
  const pathIndices = [];
  let index = member * 2;
  for (let i = 0; i < DEPTH; i++) {
    pathElements.push((levels[i][index ^ 1] ?? zeros[i]).toString());
    pathIndices.push((index & 1).toString());
    index >>= 1;
  }
  return { pathElements, pathIndices };
}

module.exports = { getRoot, getPath };
EOF
```

Members only go in even slots, leaving an empty slot beside each one. Bob's path contains whatever is next to him, so if Alice were there he would learn her leaf and could prove as her. With the gap, a path only contains hashes of several values combined, which can't be used as a leaf. There is still room for 524,288 members.

Now build the tree, publish the root and prepare Bob's private data:

```bash
cat > allowlist/2-tree.cjs <<'EOF'
const fs = require("node:fs");
const { getRoot, getPath } = require("./tree.cjs");

const members = JSON.parse(fs.readFileSync("allowlist/members.json", "utf8"));
const leaves = members.map((member) => BigInt(member.leaf));
const root = getRoot(leaves).toString();

fs.writeFileSync("allowlist/root.json", JSON.stringify({ root }));

// What the organiser sends privately to Bob, and what Bob will prove with.
const bob = members.findIndex((member) => member.name === "bob");
const input = { leaf: members[bob].leaf, ...getPath(leaves, bob), root };
fs.writeFileSync("allowlist/bob-input.json", JSON.stringify(input, null, 2));

console.log(`root: ${root}`);
EOF
```

```bash
node allowlist/2-tree.cjs
```

```text
root: 21866796815883617758911268024653278647619303338246417233644432318083347452049
```

`root.json` is the only file that is safe to publish.

## Step 4: Prove Membership

Bob makes the proof on his own computer, with the leaf and path he was given:

```bash
cat > allowlist/3-prove.cjs <<'EOF'
const fs = require("node:fs");
const snarkjs = require("snarkjs");

const DIR = "circuits/merkle_inclusion";

async function main() {
  const input = JSON.parse(fs.readFileSync("allowlist/bob-input.json", "utf8"));
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    `${DIR}/build/circuit_js/circuit.wasm`,
    `${DIR}/setup/circuit.zkey`
  );

  fs.writeFileSync("allowlist/bob-proof.json", JSON.stringify({ proof, publicSignals }, null, 2));
  console.log("public signals:", publicSignals);
}

main().then(() => process.exit(0));
EOF
```

```bash
node allowlist/3-prove.cjs
```

```text
public signals: [
  '21866796815883617758911268024653278647619303338246417233644432318083347452049'
]
```

The only public signal is the root. `bob-proof.json` doesn't contain Bob's leaf, his secret or his position.

## Step 5: Set Up the On-Chain Verifier

`contracts/registry` stores a verifying key for each circuit and checks proofs against it. The shared Testnet registry doesn't have `merkle_inclusion` yet, so deploy your own.

Build the contract, and create an account with free test XLM:

```bash
stellar contract build --manifest-path contracts/registry/Cargo.toml --optimize
stellar keys generate organiser --network testnet --fund
```

Deploy it:

```bash
stellar contract deploy \
  --wasm contracts/registry/target/wasm32v1-none/release/zksoroban_registry.wasm \
  --source-account organiser \
  --network testnet \
  --alias zk-registry \
  -- --admin organiser

export REGISTRY_ID=$(stellar contract alias show zk-registry --network testnet)
```

Convert the circuit's verifying key to the bytes the contract expects, and register it as circuit `4`. That is the ID [multi-circuit.md](../multi-circuit.md#circuit-id-assignments) gives this circuit:

```bash
cat > allowlist/vk.cjs <<'EOF'
const fs = require("node:fs");
const { formatVerifyingKey } = require("../sdk/dist/cjs/index.js");

const vk = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { alpha, beta, gamma, delta, ic } = formatVerifyingKey(vk);
const hex = (bytes) => bytes.toString("hex");

fs.writeFileSync(
  "allowlist/vk.json",
  JSON.stringify({ alpha: hex(alpha), beta: hex(beta), gamma: hex(gamma), delta: hex(delta), ic: ic.map(hex) })
);
EOF
```

```bash
node allowlist/vk.cjs circuits/merkle_inclusion/setup/verification_key.json

stellar contract invoke --id zk-registry --source-account organiser --network testnet \
  -- register_circuit --id 4 --vk-file-path allowlist/vk.json

stellar contract invoke --id zk-registry --source-account organiser --network testnet \
  -- has_circuit --id 4
```

The last command prints:

```text
true
```

## Step 6: Gate the App

The app makes two checks. The proof has to be for **our** root, and the contract has to accept it:

```bash
cat > allowlist/4-gate.cjs <<'EOF'
const fs = require("node:fs");
const { TESTNET, formatProof, verifyViaRegistry } = require("../sdk/dist/cjs/index.js");

const MERKLE_INCLUSION = 4;

async function canEnter({ proof, publicSignals }) {
  // Without this check, anyone could make their own tree and prove they're in it.
  const { root } = JSON.parse(fs.readFileSync("allowlist/root.json", "utf8"));
  if (publicSignals.length !== 1 || publicSignals[0] !== root) return false;

  return verifyViaRegistry({
    network: { ...TESTNET, contractId: process.env.REGISTRY_ID },
    circuitId: MERKLE_INCLUSION,
    calldata: formatProof(proof, publicSignals),
    retry: { maxRetries: 3, baseDelayMs: 500 }
  });
}

async function main() {
  const bob = JSON.parse(fs.readFileSync("allowlist/bob-proof.json", "utf8"));
  console.log("bob:", await canEnter(bob));

  const otherList = { ...bob, publicSignals: ["12345"] };
  console.log("wrong root:", await canEnter(otherList));

  const { pi_a, pi_c } = bob.proof;
  const broken = { ...bob, proof: { ...bob.proof, pi_a: pi_c, pi_c: pi_a } };
  console.log("broken proof:", await canEnter(broken));
}

main();
EOF
```

```bash
node allowlist/4-gate.cjs
```

```text
bob: true
wrong root: false
broken proof: false
```

Bob is in, and the app only knows that he's one of the members.

The root check matters as much as the proof. The contract confirms that a proof is valid for *some* root, and it has no idea which list is yours.

`verifyViaRegistry` simulates the contract call, so it's free and needs no account. `retry` repeats it if the connection drops.

## Step 7: Remove a Member

To remove Carol, build a new tree without her and publish the new root:

```bash
node -e '
const fs = require("node:fs");
const file = "allowlist/members.json";
const members = JSON.parse(fs.readFileSync(file, "utf8"));
fs.writeFileSync(file, JSON.stringify(members.filter((member) => member.name !== "carol"), null, 2));
'
node allowlist/2-tree.cjs
node allowlist/4-gate.cjs
```

Bob's old proof was for the old root, so it stops working as well:

```text
bob: false
wrong root: false
broken proof: false
```

He needs his new path from the organiser, and a new proof:

```bash
node allowlist/3-prove.cjs
node allowlist/4-gate.cjs
```

Now it prints `bob: true` again. Every change to the list changes the root, so real apps often accept the last few roots for a short time.

When you're done, delete the `allowlist` folder.

## Limits of This Design

- **A proof can be copied.** Nothing ties it to Bob or to one visit. Anyone who sees `bob-proof.json` can use it until the root changes, so treat it like a password.
- **You can't tell members apart, even to count them.** This gate can't enforce "one vote each" or "one claim each". That needs a *nullifier*: a public value that is always the same for one member and one event, but doesn't reveal who it is.
- **The organiser knows every leaf**, so they could prove as any member.
- **Small groups give little privacy.** With three members, anyone can guess with a one in three chance. Arrival times and IP addresses can give people away too.
- **The setup is for Testnet only.** A real app needs its own trusted setup.

A stronger circuit fixes the first three: it takes the *secret* as private input, computes the leaf inside the circuit, and adds a nullifier and a public value for the session. See [security-model.md](../security-model.md) for the wider picture.

## What to Build Next

- **Check the secret in the circuit.** Combine [`merkle_inclusion`](../../circuits/merkle_inclusion/README.md) with [`poseidon_preimage`](../../circuits/poseidon_preimage/README.md), so a leaked leaf is no longer enough.
- **Add conditions.** [`range_proof`](../../circuits/range_proof/README.md) proves a hidden number is within limits, such as a membership level.
- **Require several approvals.** [`threshold_2of3`](../../circuits/threshold_2of3/README.md) proves that two of three key holders agreed.
- **Prove in the browser,** so secrets never leave the member's device: [browser-proof-generation.md](../browser-proof-generation.md).
- **Gate a contract instead of an app.** [`proof-gate`](../../contracts/examples/proof-gate/src/lib.rs) shows one contract calling another to check a proof.

Related issues:

- [#70: age verification circuit](https://github.com/yusufadeagbo/zksoroban/issues/70)
- [#71: commitment equality circuit](https://github.com/yusufadeagbo/zksoroban/issues/71)
- [#183: registering more circuits on the shared registry](https://github.com/yusufadeagbo/zksoroban/issues/183)
