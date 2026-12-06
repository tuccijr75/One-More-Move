"use strict";
// Offline trusted fixture adapter. Bind one session for the lifetime of this
// adapter; replacement or rotation requires controller.setAccess(newAdapter).
// Never pass ledger, token, or issuer/operator objects into presentation state.
function fixtureWalletAccess(accounts, token) {
  if (!accounts || typeof token !== "string") throw new TypeError("Fixture session required");
  return Object.freeze({
    access: () => "connected", // advisory; each method reauthenticates
    wallet: () => accounts.wallet(token),
    history: page => accounts.history(token, page),
    recoverPurchase: operationId => {
      const row = accounts.recover(token, operationId);
      return row && row.kind === "purchase" && row.operationId === operationId ? row : null;
    }
  });
}
module.exports = Object.freeze({fixtureWalletAccess});
