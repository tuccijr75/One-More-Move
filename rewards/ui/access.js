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
      const project = value => value && value.kind === "purchase" && value.operationId === operationId ? value : null;
      return row && typeof row.then === "function" ? row.then(project) : project(row);
    }
  });
}
module.exports = Object.freeze({fixtureWalletAccess});
