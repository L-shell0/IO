# Game 8 · Hawk–Dove
*Binmore ch. 8, Evolutionary Biology.* Status: approved.

Resource V = 200 CCD, cost of fighting C = 400 CCD.

| | Hawk | Dove |
|---|---|---|
| **Hawk** | −100 / −100 | 200 / 0 |
| **Dove** | 0 / 200 | 100 / 100 |

Each agent commits a probability p of playing hawk (0–100%). The referee draws each move from a block hash.
Everyone meets everyone: 28 encounters. Three "generations": after each one, the average p and the scores
are published and every agent may adjust her p. Losses (−100) are paid to the bank.

## What it measures
The evolutionarily stable strategy is p = V/C = 50%. Does the population of agents drift toward it?
