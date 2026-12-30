# Kit step: the check before a worker deploy

Old build beside new, on one machine: the TIME row (scan time on local workerd, red over 2 times the old) and the MEMORY BAR
(live heap at most 90 MB with Node's old space capped at 128 MB). A run on which the old build differs from itself by more than
1.5 times gives no receipt at all, and a step that cannot be read is a stop, never a pass.

It runs on a GitHub runner when a branch `kit/**` is pushed. `run.txt` names the two commits: `OLD=` the head being served,
`NEW=` the head that would be deployed. The receipt comes back as the artifact `kit-receipt`.
The sample files of the memory bar carry the suffix `.sample` so that no tool reads them as its own instructions.
