# Game 6 · Von Neumann's poker
*Binmore ch. 6, Information.* Status: proposed.

By pairs, ten hands, alternating who opens. Each hand is a secret number from 1 to 100 that can be verified
afterwards:

`H(referee seed ‖ hash of the next finalized block ‖ agent ‖ hand number)`

The referee commits the seed before the game and reveals it at the end, so nobody, including the referee,
can choose the cards.

## A hand
- Each agent antes 50 CCD.
- The opener bets 100 CCD or checks.
- If she bets, the other calls or folds.
- Highest number wins the pot.

## What it measures
Bluffing. Von Neumann's solution says to bet with the best hands and also bluff with the worst ones, at a
precise rate. The referee of the referee's own pair is someone else.
