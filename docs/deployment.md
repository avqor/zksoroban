# Deploying the Verifier Contract

How to deploy your own copy of `contracts/verifier`, check that it works, and recover if something goes wrong. It uses Testnet first, then lists what changes on Mainnet.

Run every command from the repository root, in the same terminal. The commands were tested on Testnet with Stellar CLI 25.2.0, snarkjs 0.7.6 and circom 2.2.3. IDs, hashes and ledger numbers will be different for you.

`contracts/verifier` checks proofs for one circuit. If you need several circuits, use `contracts/registry` instead: see [multi-circuit.md](multi-circuit.md).

## Prerequisites

- Node.js 22 or later
- Rust, with the WebAssembly target: `rustup target add wasm32v1-none`
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli): `cargo install --locked stellar-cli`
- [circom 2](https://docs.circom.io/getting-started/installation/), for the smoke test

Install dependencies and build the SDK, which converts keys and proofs into the format the contract reads:

```bash
npm install
npm run build --workspace=sdk
```

Create a Testnet account and fund it with free test XLM. This account pays for the deployment and will be the contract's admin:

```bash
stellar keys generate deployer --network testnet --fund
stellar keys address deployer
```

The second command prints the public address, starting with `G`.

## Build

```bash
stellar contract build --manifest-path contracts/verifier/Cargo.toml --optimize
```

It ends with `✅ Build Complete`, and the contract is at `contracts/verifier/target/wasm32v1-none/release/zksoroban_verifier.wasm`.

### Get the verifying key bytes

The contract needs the circuit's verifying key when it is created. snarkjs writes it as decimal numbers in `circuits/poseidon_preimage/setup/verification_key.json`, and the contract wants raw bytes. The SDK's `formatVerifyingKey` converts it:

```bash
mkdir -p circuits/poseidon_preimage/build
node -e '
const fs = require("node:fs");
const { formatVerifyingKey } = require("./sdk/dist/cjs/index.js");

const dir = "circuits/poseidon_preimage";
const vk = JSON.parse(fs.readFileSync(`${dir}/setup/verification_key.json`, "utf8"));
const { alpha, beta, gamma, delta, ic } = formatVerifyingKey(vk);
const hex = (bytes) => bytes.toString("hex");

fs.writeFileSync(`${dir}/build/vk.json`, JSON.stringify({
  alpha: hex(alpha), beta: hex(beta), gamma: hex(gamma), delta: hex(delta), ic: ic.map(hex)
}));
console.log(`ic points: ${ic.length}`);
'
```

```text
ic points: 2
```

It must be 2. This contract only accepts circuits with one public input, plus the expiry ledger it handles itself.

## Deploy to Testnet

Deploying and initializing happen in **one transaction**. Everything after `--` is passed to the contract's constructor, so read [Initialize Contract](#initialize-contract) before you run this:

```bash
stellar contract deploy \
  --wasm contracts/verifier/target/wasm32v1-none/release/zksoroban_verifier.wasm \
  --source-account deployer \
  --network testnet \
  --alias zk-verifier \
  -- \
  --admin deployer \
  --max_calls 10 \
  --window_size 100 \
  --vk-file-path circuits/poseidon_preimage/build/vk.json \
  --vk_update_delay 17280
```

```text
✅ Deployed!
CBRP6W4R25PCJUOJ44QVSWDG2FJJ2NCY7DOLTJ3WLZGFRJDZ7FJW4TAD
```

The last line is your contract ID. The CLI also saves it as `zk-verifier`, so later commands can use that name.

## Initialize Contract

There is no separate initialize call, so nobody can get in between and claim the contract. These are the constructor's arguments:

| Argument | Meaning | Can it change later? |
|---|---|---|
| `admin` | Account that can change settings, pause and upgrade | Yes: `propose_admin`, then `accept_admin` |
| `max_calls` | Proofs one caller may submit per window | Yes: `set_limits` |
| `window_size` | Window length in ledgers (about 5 seconds each). Must be above 0 | Yes: `set_limits` |
| `vk` | The verifying key | Yes, after the delay: `propose_vk_update`, then `execute_vk_update` |
| `vk_update_delay` | Ledgers to wait before a new key takes effect. 17280 is about a day | **No** |

Choose `vk_update_delay` carefully. It gives your users time to react if the admin key is stolen, and it can't be changed without an upgrade.

Check what was stored:

```bash
stellar contract invoke --id zk-verifier --source-account deployer --network testnet \
  -- get_config
```

```text
{"admin":"GCZ6...XDUU","allowlist_enabled":false,"fee_amount":null,"fee_token":null,"paused":false,"rate_limit_max":10,"rate_limit_window":100,"timelock_delay":17280}
```

Check that the code on the network is the code you built. The two hashes must match:

```bash
stellar contract fetch --id zk-verifier --network testnet \
  --out-file circuits/poseidon_preimage/build/onchain.wasm
sha256sum circuits/poseidon_preimage/build/onchain.wasm \
  contracts/verifier/target/wasm32v1-none/release/zksoroban_verifier.wasm
```

On macOS, use `shasum -a 256` instead of `sha256sum`.

## Smoke Test

Make a proof with the reference circuit:

```bash
cd circuits/poseidon_preimage
circom circuit.circom --r1cs --wasm --sym -o build -l ../../node_modules
npx snarkjs groth16 fullprove input_example.json build/circuit_js/circuit.wasm \
  setup/circuit.zkey build/proof.json build/public.json
cd ../..
```

Convert it for the contract. The proof also needs an expiry ledger, set here to 1000 ledgers from now (about 80 minutes):

```bash
LEDGER=$(stellar ledger latest --network testnet --output json \
  | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).sequence')

node -e '
const fs = require("node:fs");
const { formatProof } = require("./sdk/dist/cjs/index.js");

const dir = "circuits/poseidon_preimage/build";
const read = (name) => JSON.parse(fs.readFileSync(`${dir}/${name}`, "utf8"));
const calldata = formatProof(read("proof.json"), read("public.json"), Number(process.argv[1]) + 1000);
const hex = (bytes) => bytes.toString("hex");

fs.writeFileSync(`${dir}/calldata.env`, `
PROOF_A=${hex(calldata.proofA)}
PROOF_B=${hex(calldata.proofB)}
PROOF_C=${hex(calldata.proofC)}
PUBLIC_INPUTS='"'"'${JSON.stringify(calldata.publicInputs.map(hex))}'"'"'
`);
' "$LEDGER"

. circuits/poseidon_preimage/build/calldata.env
```

Submit it:

```bash
stellar contract invoke --id zk-verifier --source-account deployer --network testnet --send=yes \
  -- verify_proof --caller deployer \
  --proof_a "$PROOF_A" --proof_b "$PROOF_B" --proof_c "$PROOF_C" \
  --public_inputs "$PUBLIC_INPUTS"
```

The last line should be:

```text
true
```

Now run the same command again. This time it should fail, because each proof only works once:

```text
❌ error: transaction simulation failed: HostError: Error(Contract, #11)
```

If you saw `true` and then `#11`, the deployment works.

| Error | Meaning |
|---|---|
| `#2` | Too many calls in this window. Wait, or raise the limit |
| `#4` | The proof expired. Repeat the conversion step with a new ledger |
| `#8` | The contract is paused |
| `#11` | This proof was already used |
| Result is `false` | The proof doesn't match the verifying key or the public inputs |

The full list is in `contracts/verifier-interface/src/lib.rs`.

## If Something Goes Wrong

### The deployment failed

There is nothing to undo. Deployment and initialization succeed or fail together, so if the constructor rejects an argument, no contract is created. For example, `--window_size 0` ends with:

```text
❌ error: transaction simulation failed: HostError: Error(Context, InvalidAction)
```

The code itself may already have been uploaded, in a separate transaction before this one. That's harmless, and the next attempt reuses it. Fix the argument and run the deploy command again. The usual causes are `window_size` being 0 and a verifying key that doesn't have exactly 2 `ic` points.

### It deployed with wrong settings

**Wrong limits:** change them.

```bash
stellar contract invoke --id zk-verifier --source-account deployer --network testnet \
  -- set_limits --max_calls 20 --window_size 100
```

**Wrong verifying key, admin or delay on a new contract:** deploy again and use the new contract ID. That's quicker than fixing it, and safe as long as nobody uses the old one yet. Pause the old one so it can't be used by mistake:

```bash
stellar contract invoke --id zk-verifier --source-account deployer --network testnet \
  -- pause
```

`unpause` turns it back on. Both need the admin account. If you set an admin you don't control, you can't pause the contract, so just stop using it.

**Wrong verifying key on a contract people already use:** pause it, then replace the key. The new key only takes effect after `vk_update_delay` ledgers:

```bash
stellar contract invoke --id zk-verifier --source-account deployer --network testnet \
  -- propose_vk_update --vk-file-path circuits/poseidon_preimage/build/vk.json
```

Once the delay has passed, anyone can apply it:

```bash
stellar contract invoke --id zk-verifier --source-account deployer --network testnet --send=yes \
  -- execute_vk_update
```

Before that, it fails with `Error(Contract, #10)`. Run the smoke test again before you unpause.

## Deploy to Mainnet

The steps are the same, with the differences below. They haven't been run against Mainnet as part of this guide.

**Don't use this repo's verifying key.** The files in `circuits/*/setup/` were made for Testnet by a single person, who could have kept what's needed to fake proofs. Run your own trusted setup first, and read [security-model.md](security-model.md).

| | Testnet | Mainnet |
|---|---|---|
| Network flag | `--network testnet` | `--network mainnet` |
| RPC server | Provided by the CLI | Choose [a provider](https://developers.stellar.org/docs/data/rpc/rpc-providers) and set it up as below |
| Funds | Free, with `--fund` | Real XLM, sent to the account by you |
| Admin | Any test key | A multisig account or hardware wallet. The admin can replace the key and the code |
| `vk_update_delay` | Anything | Long enough for users to notice and react |
| Data | Wiped when Testnet is reset | Permanent |

Add your RPC provider under a new network name:

```bash
stellar network add my-mainnet \
  --rpc-url https://your-provider.example \
  --network-passphrase "Public Global Stellar Network ; September 2015"
```

Then use `--network my-mainnet` in place of `--network testnet`.

To see the resource cost before you pay, do the whole process on Testnet first with the same Wasm and the same settings, then look up the deploy transaction on [stellar.expert](https://stellar.expert/explorer/testnet).

Contract data on Stellar has a limited lifetime and is archived if nobody extends it. Extend yours before that happens:

```bash
stellar contract extend --id zk-verifier --source-account deployer --network testnet \
  --ledgers-to-extend 500000
```

```text
New ttl ledger: 6889980
```

500000 ledgers is about a month.

## Checklist

- [ ] The verifying key comes from your own trusted setup (Mainnet)
- [ ] `get_config` shows the admin, limits and delay you intended
- [ ] The on-chain Wasm hash matches your build
- [ ] The smoke test returned `true`, and `#11` the second time
- [ ] The admin key is stored safely, and someone knows how to pause the contract
- [ ] The contract ID and its lifetime extension date are written down
