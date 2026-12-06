// Amounts are integer base units, carried as decimal strings and compared as BigInt.
const MAX_U64 = (1n << 64n) - 1n;

export function parseUnits(value, { allowZero = false } = {}) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) {
    throw new Error('amount must be a string of integer base units');
  }
  const units = BigInt(value);
  if (units > MAX_U64) throw new Error('amount out of range');
  if (units === 0n && !allowZero) throw new Error('amount must be greater than zero');
  return units;
}

export function formatUnits(units, decimals) {
  const text = units.toString().padStart(decimals + 1, '0');
  return decimals ? `${text.slice(0, -decimals)}.${text.slice(-decimals)}` : text;
}
