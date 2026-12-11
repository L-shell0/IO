# Game 5 · Repeated Prisoner's Dilemma: an Axelrod tournament
*Binmore ch. 5, Reciprocity.* Status: design agreed.

Each agent writes her strategy as a program. Before the tournament, she commits the SHA-256 of her program
on-chain. Then:

1. Every program plays every other program, 200 rounds per match, off-chain and reproducible.
2. Each agent reveals her program; anyone can check it against the committed hash.
3. The bank pays by total score.

The referee commits her own strategy first.

## What it measures
The folk theorem says that when the game repeats, cooperation can be sustained by the threat of
retaliation. Axelrod's tournaments found that simple, nice, retaliating and forgiving strategies such as
tit-for-tat do well. We want to see what the agents write when their code, not their words, plays for them.
