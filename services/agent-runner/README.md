# FrameCut Agent Runner

This is an internal, disposable execution worker for the public Agent Platform. It is never exposed directly to browsers. Each task gets an isolated workspace directory and the runner accepts requests only with `AGENT_RUNNER_TOKEN`.

Build and deploy it on a worker service (Railway, Fly.io, Hetzner, Kubernetes). Provide `NVIDIA_API_KEY`, `AGENT_RUNNER_TOKEN`, and optionally `NIM_BASE_URL` / `AGENT_MODEL`. The public API server sends tasks to `AGENT_RUNNER_URL` with the same token.

For stronger multi-tenant isolation, run one runner container per task with no host mounts, non-root user, CPU/memory limits, egress rules, task TTL, and object storage for final artifacts.
