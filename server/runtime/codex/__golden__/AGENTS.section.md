## Control Tower

This repository is governed by the Control Tower. Work through the stages in order, doing only the ones the
request needs:

1. **research** (Research): Read-only investigation of the codebase to gather facts before planning.
2. **plan** (Planner): Turns research findings into an explicit, reviewable implementation plan.; a person approves it before the next stage
3. **implement** (Implementer): Applies the approved plan by editing only the paths the policy allows.; a person approves it before the next stage
4. **execute** (Executer): Runs only the allowlisted verification commands and reports results.
5. **verify** (Verifier): Read-only audit of the diff and evidence against the approved plan.; a person approves it before the next stage

In a Codex session the Tower sets one sandbox for the whole session (`.codex/config.toml`): writes stay in this
repository, the network is off, secrets such as `.env` files and keys cannot be read, and `.git`, `.codex` and
CI workflows are read-only. Stage order and reviews are not enforced in a Codex session; run the pipeline from
the Tower when they must be.