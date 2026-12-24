// Dipisah supaya bisa dites tanpa browser.
export type WalletProblem = "rejected" | "no-account" | "failed" | "stopped" | "chain" | "missing" | "mainnet";
export class WalletError extends Error {
  problem: WalletProblem;
  constructor(problem: WalletProblem, text = "") {
    super(text || problem);
    this.problem = problem;
  }
}
