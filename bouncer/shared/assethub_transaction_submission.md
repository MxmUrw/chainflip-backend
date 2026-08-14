# Asset Hub transaction submission

## Cases to handle

### One logical transaction

- Concurrent callers must receive distinct nonces.
- Every retry of one logical transaction must reuse its original nonce. Using a new nonce can
  execute both the original and the retry.
- Retried candidates need increasing priority because an earlier candidate may still be in the
  transaction pool.
- The reported transaction hash must identify the signed candidate that finalized, not the
  unsigned call or its containing block.

### Candidate submission

- Signing or submitting can reject before a watcher is established.
- A submitted candidate can remain outside a block without producing a terminal status.
- The status stream can end or stop making progress without reporting a useful terminal status.
- Status callbacks and subscription setup can occur in an inconvenient order. Cleanup must work
  whether or not the unsubscribe function is available yet.

### Inclusion and reorganization

- A candidate can be included and then finalized normally.
- `Finalized` can be the first inclusion-related status observed; observing `InBlock` first must
  not be required.
- A candidate can be included and then retracted. Retraction is not failure: the same candidate
  can be included again.
- A candidate can fail to be included before the local inclusion deadline. This must permit a
  higher-priority candidate to be submitted.
- An earlier candidate can be included after its deadline and after a replacement was submitted.
  The earlier watcher must therefore remain useful.
- More than one candidate can report inclusion as forks change. Only finality decides which
  candidate executed.

### Reported failures

- A candidate can be reported as `Dropped`, `Invalid`, `Usurped`, or `FinalityTimeout`.
- A candidate's terminal failure is not necessarily failure of the logical transaction: another
  candidate with the same nonce can still finalize.
- Inclusion can carry a dispatch error. That is a final result for the logical transaction and
  must not be retried as though the call had never executed.
- A subscription or event-decoding error can occur independently of the transaction's actual
  chain state.

### Completion and cleanup

- Any candidate finalizing completes the logical transaction and all candidate watchers and
  timers must be cleaned up.
- When an expected event is requested, it must be read from the finalized candidate's result.
  Its absence should remain visible to the caller or logs.
- After the retry budget is exhausted, the logical transaction can still be unresolved: a
  candidate may be pooled or included but not finalized.
- Giving up on an unresolved nonce can block every concurrently allocated higher nonce. A final
  gap-filling candidate is needed, while accepting that the original candidate may win the race.

### Dependency behavior not to assume

- Statuses are complete, ordered, or emitted exactly once.
- A terminal-looking status for one hash describes every candidate using the same nonce.
- A watcher remains live until the transaction reaches a useful outcome.
- The RPC node's transaction-pool view perfectly reflects authored or finalized blocks.
- Library callback ordering and status classifications remain unchanged across upgrades.

## Mental model

Treat submission and confirmation as independent jobs:

1. Allocate one nonce for the logical transaction.
2. Sign candidates with that nonce and increasing tips. Submit a new candidate periodically until
   the logical transaction is found in a finalized block.
3. After every submission, scan each newly finalized canonical block for any signed candidate
   hash. A matching extrinsic is the only completion signal.
4. Read dispatch errors and the expected event from that finalized extrinsic's events.
5. If no candidate finalizes within the retry budget, submit a higher-priority no-op with the same
   nonce to unblock later transactions, then report the unresolved transaction.

This deliberately does not model `Ready`, `Broadcast`, `InBlock`, `Retracted`, `Usurped`, or other
transaction-pool statuses. Those statuses describe observations about individual candidates on a
non-final chain. They are useful diagnostics, but they are not needed to establish the result of
the logical transaction.

The model has three substrate assumptions:

- Only one transaction for an account nonce can execute on the finalized chain.
- A signed extrinsic's hash is stable and matches the hash of the encoded extrinsic in a block.
- Finalized block hashes, bodies, and events for the small interval being watched are queryable.

These are protocol and finalized-chain properties. The implementation does not depend on
transaction-pool policy, watcher lifetime, callback ordering, intermediate fork notifications, or
the precise meaning assigned to non-final status variants by a particular SDK version.

## Consequences

- Retraction needs no branch: a retracted block is never scanned as finalized.
- A timed-out candidate remains observable because its hash stays in the candidate set.
- A replacement reporting an error cannot hide an earlier candidate that later finalizes.
- Retry timing becomes intentionally simple: no matching finalized candidate by the deadline means
  submit another candidate. Submitting a replacement while an earlier candidate is in a non-final
  block is harmless because every candidate uses the same nonce.
- Confirmation may lag inclusion by the chain's normal finality delay. That is acceptable because
  callers already require a finalized result, particularly when reading `PureCreated`.
