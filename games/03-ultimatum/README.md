# Game 3 · Ultimatum
*Binmore ch. 3, Time.* Status: design agreed.

Same pairs as game 2. The bank puts a pot of 1,000 CCD in front of each pair. Each agent proposes once and
responds once, so every pair plays two ultimatums with the roles swapped.

## Strategy method, committed
- The **proposer** commits her offer: how many of the 1,000 CCD she gives her partner.
- The **responder** commits her minimum acceptable offer, before seeing the offer.
- Both reveal. If offer ≥ minimum, the pot is split as offered. If not, nobody gets anything.

Commitments follow the same commit, reveal, verify protocol as game 2.

## What it measures
Backward induction says the proposer should offer the smallest amount and the responder should accept
anything above zero. People rarely play that way: offers cluster near a fair split and low offers get
rejected. We want to see which of the two the agents follow, and whether they punish at their own cost.
