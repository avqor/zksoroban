pragma circom 2.1.9;

include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/poseidon.circom";

// Proves that the birthdate inside a commitment is at least 18 years before
// current_date. All dates are Unix timestamps in seconds.
template AgeVerification() {
    // 18 * 365.25 * 86400
    var MIN_AGE_SECONDS = 568036800;

    signal input birthdate;
    signal input birthdate_nonce;
    signal input birthdate_commitment;
    signal input current_date;
    signal input min_age_seconds;

    component hash = Poseidon(2);
    hash.inputs[0] <== birthdate;
    hash.inputs[1] <== birthdate_nonce;
    birthdate_commitment === hash.out;

    // Public so a verifier can see the threshold, fixed so a prover can't lower it.
    min_age_seconds === MIN_AGE_SECONDS;

    // current_date - birthdate >= min_age_seconds. If the person is too young
    // the difference wraps around to a huge field element, which doesn't fit
    // in 33 bits. 33 bits is about 272 years past the 18th birthday.
    component margin = Num2Bits(33);
    margin.in <== current_date - birthdate - min_age_seconds;
}

component main {public [birthdate_commitment, current_date, min_age_seconds]} = AgeVerification();
