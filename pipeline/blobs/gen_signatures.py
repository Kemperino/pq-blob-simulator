#!/usr/bin/env python3
"""Signs N random messages with one standard-profile leanSPHINCS key, using the reference signer of
ethereum/lean-sphincs (evm/sphincs.py), and writes pk.bin and sig<i>.bin to data/fixtures/leansphincs-160/.

  git clone https://github.com/ethereum/lean-sphincs /tmp/lean-sphincs
  python3 pipeline/blobs/gen_signatures.py /tmp/lean-sphincs 8      # about 3 min for the key, 23 s per signature
"""
import os
import sys

repo, count = sys.argv[1], int(sys.argv[2])
sys.path.insert(0, os.path.join(repo, "evm"))
import sphincs as s  # noqa: E402

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "data", "fixtures", "leansphincs-160")
os.makedirs(out, exist_ok=True)
pk, sk = s.keygen(bytes([7]) * 32, s.STANDARD)
open(os.path.join(out, "pk.bin"), "wb").write(pk)
for i in range(count):
    m = os.urandom(s.MSG_LEN)
    sig = s.sign(sk, m)
    assert sig is not None and len(sig) == s.SIG and s.verify(pk, m, sig)
    open(os.path.join(out, f"sig{i}.bin"), "wb").write(sig)
    print("signature", i, flush=True)
