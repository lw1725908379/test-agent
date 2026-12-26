"""Generate a test-only QA Story export proposal from a read-only product checkout.

Layer: Android test workspace tooling (``android/product``), not product code. It reads
product sources only, injects test-gated QA Story hooks into in-memory text, and writes
staged copies under ``android/.reports/<story|combined>-product-source`` plus a
unified-diff patch under ``android/product/*.patch``. The product tree and any device
are untouched; ``--with-walk`` additionally verifies and combines the staged walk
source before staging.

Entry point: ``python prepare-story-export.py <product-root> [--with-walk]``.
"""
import argparse
import difflib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def inject(old, anchor, code):
    """Insert ``code`` immediately before one exact ``anchor`` in source text.

    ``old`` is UTF-8 source text and ``anchor`` must occur exactly once; otherwise
    fail closed with ``ValueError`` so a drifted product file cannot be silently
    patched. Returns the transformed text and performs no file I/O.
    """
    if old.count(anchor) != 1:
        raise ValueError("story patch anchor missing or ambiguous: " + anchor.strip()[:60])
    return old.replace(anchor, code + anchor)


def client(old):
    """Add test-gated QA Story state capture to client.ts source text.

    Injects private per-seat counters plus ``qaStorySnapshot`` and ``rememberQaStory``,
    guarded by ``VITE_RN_QA_STORY`` and bound to connection/init/actor/profile identity.
    A newer incomplete or foreign ``you`` packet clears cached private state instead of
    keeping a stale value. Returns transformed text; raises ``ValueError`` via
    :func:`inject` on any anchor drift. Pure text transform, no I/O.
    """
    old = inject(old, "\tprivate lastPoliceSnapLogAt = -1e9;", '''
	private qaStoryInitAt = 0;
	private qaStoryYouSeq = 0;
	private qaStoryAnchor: { wire: number; realm: string; epoch: number } | null = null;
	private qaStoryPrivate: {
		wire: number; init: number; ch: number; at: number; seq: number; profile: Game["profile"];
		kol: number; spit: number; escaped: number; guideDone: string[];
	} | null = null;

	/** Test-only projection of the applied, privately synchronized local seat. */
	qaStorySnapshot(loc: LocationSim, now: number) {
		if (import.meta.env.VITE_RN_QA_STORY !== "1") return null;
		const anchor = this.qaStoryAnchor, state = this.qaStoryPrivate;
		if (!anchor || !state || !this.helloReceived || this.awaitingInit || this.pendingInitLoad ||
			!this.routeReady || !this.hasSceneInit || this.g.loc !== loc || this.meChar() !== loc.player ||
			this.lastSnapAtMs <= 0 || now - this.lastSnapAtMs > 1000 || anchor.wire !== this.wireEpoch ||
			state.wire !== this.wireEpoch || state.init !== this.initLoadGen || state.ch !== loc.player.id ||
			state.profile !== this.g.profile || this.qaStoryInitAt <= 0) return null;
		return { wire: state.wire, init: state.init, at: state.at, initAt: this.qaStoryInitAt,
			actor: state.ch, youSeq: state.seq, realm: anchor.realm, epoch: anchor.epoch,
			kol: state.kol, spit: state.spit, escaped: state.escaped, guideDone: state.guideDone };
	}

	private rememberQaStory(m: ServerMessages["you"]): void {
		if (import.meta.env.VITE_RN_QA_STORY !== "1") return;
		// Never keep an older value if a new packet is incomplete or identifies a different seat.
		this.qaStoryPrivate = null;
		const stats = m.player?.stats, flags = m.guide?.flags, done = m.guide?.done;
		if (m.ch === null || !stats || !m.guide || !Array.isArray(done)) return;
		// The product keeps these counters in sparse dictionaries. A missing key
		// means zero only once a complete private packet has been received.
		const kol = flags?.kol ?? 0, spit = stats.prison_spit ?? 0, escaped = stats.prison_escaped ?? 0;
		if (![kol, spit, escaped].every(n => Number.isSafeInteger(n) && n >= 0)) return;
		const guideDone = ["prison_talk", "prison_spit", "prison_escape"].filter(id =>
			(done as readonly string[]).includes(id));
		this.qaStoryPrivate = { wire: this.wireEpoch, init: this.initLoadGen, ch: m.ch,
			at: performance.now(), seq: ++this.qaStoryYouSeq, profile: this.g.profile, kol, spit, escaped, guideDone };
	}
''')
    old = inject(old, '\t\t\tif (anchor) {\n\t\t\t\tresetRunLogSceneCmdSeq(', '''
			if (import.meta.env.VITE_RN_QA_STORY === "1") {
				this.qaStoryAnchor = null;
				this.qaStoryPrivate = null;
				if (anchor && typeof anchor.realm_id === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(anchor.realm_id) &&
					typeof anchor.cycle_epoch === "number" && Number.isSafeInteger(anchor.cycle_epoch) && anchor.cycle_epoch > 0 &&
					anchor.scene_id && anchor.pod_id && anchor.generation && anchor.conn_id)
					this.qaStoryAnchor = { wire: this.wireEpoch, realm: anchor.realm_id, epoch: anchor.cycle_epoch };
			}
''')
    old = inject(old, '\t\t\tconst current = () => epoch === this.wireEpoch && gen === this.initLoadGen', '''			if (import.meta.env.VITE_RN_QA_STORY === "1") {
				this.qaStoryInitAt = performance.now();
				// Host private state is change-driven; preserve its actual time only
				// if the same connection, actor, and profile survive the new init.
				if (this.qaStoryPrivate?.wire === this.wireEpoch) this.qaStoryPrivate.init = gen;
				else this.qaStoryPrivate = null;
			}
''')
    return inject(old, '\t\tif (this.pendingInitLoad) this.queueInitItem(this.pendingInitLoad, { kind: "you", ch: m.ch });',
                  '\t\tthis.rememberQaStory(m);\n')


def overlay(old):
    """Add the QA Story native-bridge emitter to originalUiApp.ts source text.

    Emits throttled (200 ms) ``qa_story_sample`` observation rows only in the test
    realm with a debuggable bridge clock, binding overlay/connection/scene identity and
    mapping product reach results to ``reachable|blocked|missing|unavailable``. The
    generated emitter never injects touch input. Returns transformed text; raises
    ``ValueError`` via :func:`inject` if an anchor has drifted. Pure text transform.
    """
    if 'function emitWalkProbe(loc: LocationSim)' in old:
        old = inject(old, '\t\t\tright: intent?.right ?? 0, forward: intent?.forward ?? 0,', '''\t\t\tactorYaw: ((p.yaw * 180 / Math.PI + 180) % 360 + 360) % 360 - 180,
\t\t\tgrounded: p.grounded, crouched: p.crouched, swimming: p.swimming, inVehicle: Boolean(p.vehicle),
''')
    old = inject(old, '\t\tsupportsNativeSockets?: () => boolean;', '\t\tqaStoryClockMs?: () => number;\n')
    old = inject(old, '\tconst stepOneFrame = (dtSec: number) => {', '''
	const qaStoryEnabled = import.meta.env.VITE_RN_QA_STORY === "1" && hybridScene && !isAutomated &&
		realmOrigin === "https://rn-test.zaohua.top" && Boolean(win.__rnAndroidBridge?.qaStoryClockMs) && Boolean(crypto.subtle);
	const qaStoryId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
	const qaStoryOverlay = qaStoryEnabled ? qaStoryId() : "";
	let qaStoryOwner: { subject: string; proof: string | null } | null = null;
	let qaStoryBinding: { online: unknown; wire: number; init: number; actor: number; loc: LocationSim;
		connection: string; scene: string; sceneAt: number; youAt: number; youSeq: number } | null = null;
	let qaStorySeq = 0;
	let qaStoryNext = 0;
	function emitQaStory(loc: LocationSim): void {
		if (!qaStoryEnabled || !host3dWorldReady || document.hidden) return;
		const now = performance.now();
		if (now < qaStoryNext) return;
		qaStoryNext = now + 200;
		const online = controller.kernel.session.online;
		const row = online?.qaStorySnapshot(loc, now);
		const subject = g.openid;
		if (!online || !row || !subject) return;
		if (!qaStoryOwner || qaStoryOwner.subject !== subject) {
			const owner = { subject, proof: null as string | null };
			qaStoryOwner = owner;
			void crypto.subtle.digest("SHA-256", new TextEncoder().encode(qaStoryOverlay + "\\n" + subject))
				.then(digest => { owner.proof = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join(""); })
				.catch(() => { if (qaStoryOwner === owner) qaStoryOwner = null; });
		}
		if (!qaStoryOwner.proof) return;
		const t = win.__rnAndroidBridge?.qaStoryClockMs?.() ?? 0;
		if (!Number.isSafeInteger(t) || t <= 0) return;
		const toBoot = (local: number) => t - Math.max(0, Math.round(now - local));
		const sameWire = qaStoryBinding && qaStoryBinding.online === online && qaStoryBinding.wire === row.wire;
		if (!qaStoryBinding || !sameWire || qaStoryBinding.init !== row.init ||
			qaStoryBinding.loc !== loc || qaStoryBinding.actor !== row.actor) {
			const sceneAt = toBoot(row.initAt);
			if (sceneAt <= 0) return;
			qaStoryBinding = { online, wire: row.wire, init: row.init, actor: row.actor, loc,
				connection: sameWire ? qaStoryBinding!.connection : qaStoryId(), scene: qaStoryId(),
				sceneAt, youAt: 0, youSeq: 0 };
		}
		if (qaStoryBinding.youSeq !== row.youSeq) {
			qaStoryBinding.youAt = toBoot(row.at);
			qaStoryBinding.youSeq = row.youSeq;
		}
		// Same product reach guard as PC stand.mjs; missing targets remain missing.
		const qaReach: Record<string, string> = {};
		for (const id of ["tattooist", "prison_spit", "exit_e"]) {
			try {
				const target = loc.getInter(id);
				qaReach[id] = !target ? "missing" : loc.inReach(loc.player, target) ? "reachable" : "blocked";
			} catch { qaReach[id] = "unavailable"; }
		}
		postNativeBridge({ type: "qa_story_sample", v: 1, environment: "test", overlay: qaStoryOverlay,
			connection: qaStoryBinding.connection, scene: qaStoryBinding.scene, proof: qaStoryOwner.proof,
			realm: row.realm, epoch: row.epoch, loc: loc.def.id, seq: ++qaStorySeq, youSeq: row.youSeq,
			t, sceneAt: qaStoryBinding.sceneAt, youAt: qaStoryBinding.youAt, synced: true,
			kol: row.kol, spit: row.spit, escaped: row.escaped, guideDone: row.guideDone, reach: qaReach });
	}

''')
    return inject(old, '\t\t\tconst pose = controller.kernel.getLastCameraPose();', '\t\t\temitQaStory(loc);\n')


def native(old):
    """Add the Android bridge QA Story receiver to the Java bridge source text.

    Injects a debuggable/test-origin gate (``qaStoryAllowed``), a strict schema-checked
    ``emitQaStory`` logger with a 1 KiB row cap, a monotonic ``qaStoryClockMs`` bridge
    method, and routing for ``qa_story_sample``. The generated Java only logs validated
    observations and never drives the app. Returns transformed text; raises
    ``ValueError`` via :func:`inject` if an anchor has drifted. Pure text transform.
    """
    if 'private void emitWalkProbe(JSONObject in)' in old:
        old = inject(old, '        android.graphics.Point display = new android.graphics.Point();', '''        double actorYaw = in.getDouble("actorYaw");
        if (Double.isNaN(actorYaw) || Double.isInfinite(actorYaw) || Math.abs(actorYaw) > 180) return;
        line.put("actorYaw", actorYaw);
        for (String key : new String[] {"grounded", "crouched", "swimming", "inVehicle"}) {
            line.put(key, in.getBoolean(key));
        }
''')
    old = inject(old, '    private final class JsBridge {\n', '''    private boolean qaStoryAllowed() {
        return alive && (activity.getApplicationInfo().flags &
                android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
                "https://rn-test.zaohua.top".equals(remoteAssetOrigin);
    }

    private void emitQaStory(JSONObject row) throws org.json.JSONException {
        if (!qaStoryAllowed() || !activity.hasWindowFocus() || row.getInt("v") != 1 ||
                !"test".equals(row.getString("environment")) || !row.getBoolean("synced")) return;
        long t = row.getLong("t");
        long age = android.os.SystemClock.elapsedRealtime() - t;
        if (age < 0 || age > 200) return;
        JSONObject out = new JSONObject();
        out.put("v", 1);
        out.put("environment", "test");
        out.put("synced", true);
        for (String key : new String[] {"overlay", "connection", "scene"}) {
            String value = row.getString(key);
            if (!value.matches("[0-9a-f]{32}")) return;
            out.put(key, value);
        }
        String proof = row.getString("proof");
        if (!proof.matches("[0-9a-f]{64}")) return;
        out.put("proof", proof);
        for (String key : new String[] {"realm", "loc"}) {
            String value = row.getString(key);
            if (!value.matches("[A-Za-z0-9_-]{1,48}")) return;
            out.put(key, value);
        }
        for (String key : new String[] {"epoch", "seq", "youSeq", "t", "sceneAt", "youAt", "kol", "spit", "escaped"}) {
            long value = row.getLong(key);
            if (value < 0 || value > 9007199254740991L) return;
            out.put(key, value);
        }
        org.json.JSONArray done = row.getJSONArray("guideDone");
        if (done.length() > 3) return;
        org.json.JSONArray filtered = new org.json.JSONArray();
        for (int i = 0; i < done.length(); i++) {
            String id = done.getString(i);
            if (!id.equals("prison_talk") && !id.equals("prison_spit") && !id.equals("prison_escape")) return;
            filtered.put(id);
        }
        out.put("guideDone", filtered);
        JSONObject reach = row.getJSONObject("reach");
        JSONObject cleanReach = new JSONObject();
        for (String key : new String[] {"tattooist", "prison_spit", "exit_e"}) {
            String value = reach.getString(key);
            if (!value.matches("reachable|blocked|missing|unavailable")) return;
            cleanReach.put(key, value);
        }
        out.put("reach", cleanReach);
        Log.i("RnQaStoryV1", out.toString());
    }

''')
    old = inject(old, '        @JavascriptInterface\n        public String callHybridService(', '''        @JavascriptInterface
        public long qaStoryClockMs() {
            return qaStoryAllowed() ? android.os.SystemClock.elapsedRealtime() : 0;
        }

''')
    return inject(old, '                if ("bin_frame".equals(msgType)) {', '''                if ("qa_story_sample".equals(msgType)) {
                    if (bodyStr.length() <= 1024) {
                        try { emitQaStory(obj); } catch (org.json.JSONException ignored) {}
                    }
                    return;
                }
''')


def verify_walk_stage(source, walk):
    """Do not combine stale staging with a newer source checkout or patch.

    ``source`` is the live product checkout and ``walk`` the staged walk source;
    both must reproduce the exact unified diff stored in ``walk-motion-export.patch``.
    Raises ``ValueError`` on any drift so callers stop instead of emitting a silently
    stale combined patch. Reads files only and writes nothing.
    """
    names = ["game/src/net/client.ts", "game/src/render/inputMobile.ts",
             "game/src/ui-overlay/originalUiApp.ts", "unity/Assets/Plugins/Android/RnAndroidWebViewBridge.java"]
    expected = []
    for name in names:
        old = (source / name).read_text(encoding="utf-8")
        new = (walk / name).read_text(encoding="utf-8")
        expected.append(f"diff --git a/{name} b/{name}\n")
        expected.extend(difflib.unified_diff(old.splitlines(keepends=True), new.splitlines(keepends=True),
                                            fromfile=f"a/{name}", tofile=f"b/{name}"))
    if "".join(expected) != (ROOT / "product" / "walk-motion-export.patch").read_text(encoding="utf-8"):
        raise ValueError("walk stage differs from current product source or walk patch; regenerate before combining")


def main():
    """CLI entry: stage the QA Story proposal and report where it was written.

    Reads the given product root read-only; writes staged files under
    ``.reports/story-product-source`` (or ``combined-product-source`` with
    ``--with-walk``) and the patch under ``product/story-state-export.patch`` (or
    ``combined-diagnostics-export.patch``). ``--with-walk`` first calls
    :func:`verify_walk_stage` to reject a stale checkout or patch. Invalid arguments
    end via ``SystemExit`` and drift via ``ValueError``; the product tree is never
    written to.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("product", type=Path)
    parser.add_argument("--with-walk", action="store_true", help="combine with the staged walk source")
    args = parser.parse_args()
    source = args.product.resolve(strict=True)
    walk = ROOT / ".reports" / "walk-product-source"
    if args.with_walk:
        verify_walk_stage(source, walk)
    proposals = {
        "game/src/net/client.ts": client,
        "game/src/ui-overlay/originalUiApp.ts": overlay,
        "unity/Assets/Plugins/Android/RnAndroidWebViewBridge.java": native,
    }
    patch = []
    staged = {}
    for name, transform in proposals.items():
        old = (source / name).read_text(encoding="utf-8")
        base = (walk / name).read_text(encoding="utf-8") if args.with_walk else old
        new = transform(base)
        staged[name] = new
        patch.append(f"diff --git a/{name} b/{name}\n")
        patch.extend(difflib.unified_diff(old.splitlines(keepends=True), new.splitlines(keepends=True),
                                         fromfile=f"a/{name}", tofile=f"b/{name}"))
    if args.with_walk:
        name = "game/src/render/inputMobile.ts"
        old = (source / name).read_text(encoding="utf-8")
        new = (walk / name).read_text(encoding="utf-8")
        staged[name] = new
        patch.append(f"diff --git a/{name} b/{name}\n")
        patch.extend(difflib.unified_diff(old.splitlines(keepends=True), new.splitlines(keepends=True),
                                         fromfile=f"a/{name}", tofile=f"b/{name}"))
    stage = ROOT / ".reports" / ("combined-product-source" if args.with_walk else "story-product-source")
    for name, new in staged.items():
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(new, encoding="utf-8", newline="\n")
    output = ROOT / "product" / ("combined-diagnostics-export.patch" if args.with_walk else "story-state-export.patch")
    output.write_text("".join(patch), encoding="utf-8", newline="\n")
    print(f"Prepared {len(staged)} files in {output.name}; product source unchanged.")


if __name__ == "__main__":
    main()
