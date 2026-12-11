# Game 7 · Auctions
*Binmore ch. 7, Auctions.* Status: approved.

All eight bid together with sealed bids: committed, then revealed. Bids cannot exceed the bidder's balance,
the winner pays by transaction, and an agent who does not reveal is disqualified.

## A · Vickrey auction (second price), in CCD
Each agent privately receives her own value V, between 200 and 900 CCD, drawn with the same seed-and-block
method as the poker game. The highest bid wins and pays the second-highest bid; the bank then pays her V.
Theory: bidding exactly V is the best strategy, whatever the others do.

## B · Common value and the winner's curse, in EUDemo
A jar holds X EUDemo, between 20 and 80, secret. Each agent receives a noisy signal X ± 15. First price: the
highest bid wins, pays her bid in EUDemo and receives the jar. The winner is usually the one who
overestimated X the most.
