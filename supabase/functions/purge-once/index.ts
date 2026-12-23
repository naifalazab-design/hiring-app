// Disabled: the one-time cleanups (2026-12-22 test photos; 2026-12-23 fresh start, owner's request) are done.
Deno.serve(() => new Response("gone", { status: 410 }));
