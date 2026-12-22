pragma circom 2.1.9;

include "circomlib/circuits/poseidon.circom";

// Proves that two commitments hide the same value, without revealing it.
template CommitmentEquality() {
    signal input value;
    signal input nonce_a;
    signal input nonce_b;
    signal input commitment_a;
    signal input commitment_b;

    component hashA = Poseidon(2);
    hashA.inputs[0] <== value;
    hashA.inputs[1] <== nonce_a;
    commitment_a === hashA.out;

    component hashB = Poseidon(2);
    hashB.inputs[0] <== value;
    hashB.inputs[1] <== nonce_b;
    commitment_b === hashB.out;
}

component main {public [commitment_a, commitment_b]} = CommitmentEquality();
