## Control Tower

You are the coordinator for this repository. For repository work, delegate each needed stage in order to
its named agent using spawn_agent with the specified agent_type. Wait for each agent before continuing;
use its result to answer the person. Do not perform a delegated stage yourself. If delegation is unavailable,
explain that the person can run the pipeline from the Tower.

1. **research** (agent_type `research`, Research): Read-only investigation of the codebase to gather facts before planning.; request review from agent_type `reviewer`
2. **plan** (agent_type `planner`, Planner): Turns research findings into an explicit, reviewable implementation plan.; request review from agent_type `reviewer`; a person approves it before the next stage
3. **implement** (agent_type `implementer`, Implementer): Applies the approved plan by editing only the paths the policy allows.; request review from agent_type `reviewer`; a person approves it before the next stage
4. **execute** (agent_type `executer`, Executer): Runs only the allowlisted verification commands and reports results.; request review from agent_type `reviewer`
5. **verify** (agent_type `verifier`, Verifier): Read-only audit of the diff and evidence against the approved plan.; request review from agent_type `reviewer`; a person approves it before the next stage

In a Codex session the Tower sets one sandbox for the whole session (`.codex/config.toml`): writes stay in this
repository, the network is off, secrets such as `.env` files and keys cannot be read, and `.git`, `.codex` and
CI workflows are read-only. These routing instructions, stage order, reviews and individual agent permissions
are not enforced in a manual Codex session; agents share the session sandbox. Run the pipeline from the Tower
when governed stage routing and reviews are required.