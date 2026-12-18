/** Turns a positive sequence value into a short, unique till label: A..Z, AA.. */
export function receiptCodeFromSequence(sequence: string | bigint): string {
  let value = BigInt(sequence);
  if (value < 1n) throw new RangeError("Receipt code sequence must be positive.");

  let code = "";
  while (value > 0n) {
    value -= 1n;
    code = String.fromCharCode(65 + Number(value % 26n)) + code;
    value /= 26n;
  }
  return code;
}
