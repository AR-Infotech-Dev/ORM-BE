export const MODULE_TABLE = "stock";
export const LEDGER_TABLE = "stock_ledger";
export const DEFAULT_WAREHOUSE_ID = 0;

export const TXN = {
  OPENING: "opening",
  INWARD: "inward",
  RESERVE: "reserve",
  RELEASE: "release",
  DISPATCH: "dispatch",
  RETURN_IN: "return_in",
  ADJUST_IN: "adjust_in",
  ADJUST_OUT: "adjust_out"
};

// Pratyek movement cha total_qty ani reserved_qty var parinam: +1 vadhto, -1 kami hoto, 0 badalat nahi
export const TXN_EFFECT = {
  [TXN.OPENING]: { total: 1, reserved: 0 },
  [TXN.INWARD]: { total: 1, reserved: 0 },
  [TXN.RETURN_IN]: { total: 1, reserved: 0 },
  [TXN.ADJUST_IN]: { total: 1, reserved: 0 },
  [TXN.ADJUST_OUT]: { total: -1, reserved: 0 },
  [TXN.RESERVE]: { total: 0, reserved: 1 },
  [TXN.RELEASE]: { total: 0, reserved: -1 },
  [TXN.DISPATCH]: { total: -1, reserved: -1 }
};

// Ya movements sathi remark (reason) mandatory
export const REMARK_REQUIRED = [TXN.ADJUST_IN, TXN.ADJUST_OUT];
