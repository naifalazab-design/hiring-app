// Disabled: the one-time cleanup of 2026-12-22 (test photos removed at the owner's request) is done.
Deno.serve(() => new Response("gone", { status: 410 }));
