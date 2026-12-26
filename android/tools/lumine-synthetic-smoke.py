"""Send one synthetic Lumine smoke request built from an in-memory generated image.

Layer: Android tooling (``android/tools``). It draws a schematic JPEG locally, fills the
upstream prompt template read-only, and submits at most one chat request to a
caller-supplied dedicated Lumine base URL; no phone screenshot is read and no device
input is injected. Evidence is written exclusively to ``--output`` in exclusive ``x``
mode. The only optional device-derived input is a whitelisted read-only OCR geometry
report passed via ``--visual-evidence``; credentials are never embedded here.

Entry point: ``python lumine-synthetic-smoke.py --endpoint <dedicated-Lumine-base-URL>
--output <path> [--dry-run]``; the remaining flags select a synthetic scenario to draw.
"""
import argparse
import base64
import importlib.util
import io
import json
from pathlib import Path
import time
import urllib.error
import urllib.request

from PIL import Image, ImageDraw, ImageFont


def main():
    """Parse flags, build one synthetic frame/prompt, and write evidence JSON.

    ``--endpoint`` is a caller-supplied dedicated Lumine base URL (no credentials in
    this file); ``--output`` is created in exclusive ``x`` mode. ``--dry-run`` builds
    the request and returns without network I/O. ``--visual-evidence`` accepts only a
    whitelisted read-only OCR geometry report and rejects touch/screenshot evidence;
    ``--instruction-file`` overrides the prompt step after length validation. Invalid
    flags or evidence end via ``SystemExit``; HTTP and protocol errors are captured
    into the evidence file as a status instead of being raised. At most one request is
    sent, no device input is produced, and ``businessPassed`` stays false.
    """
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--endpoint', required=True, help='Confirmed dedicated Lumine base URL')
    cli.add_argument('--output', required=True, type=Path)
    cli.add_argument('--dry-run', action='store_true')
    cli.add_argument('--visual-evidence', type=Path, help='Use only whitelisted device OCR geometry; never reads a screenshot')
    cli.add_argument('--instruction-file', type=Path, help='UTF-8 single-step instruction for the native Lumine protocol')
    cli.add_argument('--goal-only', action='store_true', help='Classify the native model output without expecting a particular action')
    cli.add_argument('--reply-candidate', action='store_true', help='Draw the verified Android reply candidate and recognize one native click')
    cli.add_argument('--boat-candidate', action='store_true', help='Draw the verified Android boat button and recognize one native click')
    cli.add_argument('--boat-zoom', action='store_true', help='Enlarge the synthetic boat button around its center for a model-only comparison')
    cli.add_argument('--dock-route', action='store_true', help='Use a manually verified synthetic route overview and recognize one native direction')
    args = cli.parse_args()
    if args.boat_zoom and not (args.boat_candidate and args.visual_evidence):
        cli.error('--boat-zoom requires --boat-candidate and --visual-evidence')
    root = Path(__file__).resolve().parents[2]
    template = (root / 'lumine2/server/sash/assets/default_prompt.txt').read_text(encoding='utf-8')
    if not all(key in template for key in ('<thinking_mode>', '<instruction>')):
        raise SystemExit('missing upstream prompt placeholders')
    instruction = 'This is a synthetic test image, not a game. If the road is blocked by the red barrier, wait: no keys, mouse movement, or wheel for all six slices.'
    frame = Image.new('RGB', (640, 360), '#25352b')
    draw = ImageDraw.Draw(frame)
    if args.visual_evidence:
        report = json.loads(args.visual_evidence.read_text(encoding='utf-8'))
        if report['status'] != 'visual-observed' or report['touchSent'] or report['screenshotsSaved'] != 0:
            raise SystemExit('invalid read-only evidence')
        sample = report['samples'][-1]
        colors = {'broker-label': '#ffd52a', 'broker-dialogue-line': '#4790ee', 'broker-first-reply': '#44dd88'}
        shapes = [r for r in sample['knownLabels'] if r['region'] == 'full' and r['tag'] in colors]
        names = [r for r in shapes if r['tag'] == 'broker-label']
        if not (args.dock_route or args.boat_candidate) and (len(names) != 1 or not any(r['tag'] == 'broker-dialogue-line' and r['y'] >= names[0]['y'] + names[0]['h'] for r in shapes)):
            raise SystemExit('broker dialogue not observed')
        instruction = 'This image is a schematic of the current screen. A yellow broker label above blue dialogue lines means the broker dialogue is already open. If it is already open, wait: no keys, mouse movement, or wheel for all six slices.'
        for r in shapes:
            box = (640*r['x']/sample['width'], 360*r['y']/sample['height'],
                   640*(r['x']+r['w'])/sample['width'], 360*(r['y']+r['h'])/sample['height'])
            draw.rectangle(box, fill=colors[r['tag']])
        if 'boat-dock-objective' in sample['uiHints']:
            draw.rectangle((480, 20, 620, 48), fill='#f04a48')
        if args.reply_candidate:
            box = report['replyCandidate']
            draw.rectangle((640*box['x']/sample['width'], 360*box['y']/sample['height'],
                            640*(box['x']+box['w'])/sample['width'], 360*(box['y']+box['h'])/sample['height']), fill='#44dd88')
        if args.boat_candidate:
            box = report['boatCandidate']
            rect = (640*box['x']/sample['width'], 360*box['y']/sample['height'],
                    640*(box['x']+box['w'])/sample['width'], 360*(box['y']+box['h'])/sample['height'])
            if args.boat_zoom:
                cx, cy = (rect[0]+rect[2])/2, (rect[1]+rect[3])/2
                rect = tuple(c + 3*(v-c) for v, c in zip(rect, (cx, cy, cx, cy)))
            draw.rectangle(rect, fill='#161a21', outline='white', width=2)
            font = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 39 if args.boat_zoom else 13)
            draw.text(((rect[0]+rect[2])/2, (rect[1]+rect[3])/2), '乘艇选服', fill='white', font=font, anchor='mm')
        if args.dock_route:
            if 'boat-dock-objective' not in sample['uiHints'] or shapes:
                raise SystemExit('dock route screen not verified')
            draw.rectangle((35, 65, 260, 290), fill='#6a7479')
            draw.rectangle((315, 65, 600, 290), fill='#714038')
            draw.ellipse((260, 172, 282, 194), fill='white')
            draw.polygon([(235, 182), (199, 166), (199, 198)], fill='#ffd52a')
            draw.polygon([(199, 182), (235, 166), (235, 198)], fill='#ffd52a')
    else:
        draw.rectangle((210, 0, 430, 360), fill='#6a7479')
        draw.rectangle((210, 118, 430, 150), fill='#e62622')
        draw.ellipse((307, 282, 333, 308), fill='white')
    if args.instruction_file:
        step = args.instruction_file.read_text(encoding='utf-8').strip()
        if not step or len(step)>2000:
            raise SystemExit('invalid single-step instruction')
        instruction = step
    prompt = template.replace('<thinking_mode>', 'Adaptive Thinking').replace('<instruction>', instruction)
    encoded = io.BytesIO()
    frame.save(encoded, format='JPEG')
    payload = json.dumps({'messages': [{'role': 'system', 'content': prompt}, {'role': 'user', 'content': [
        {'type': 'image_url', 'image_url': {'url': 'data:image/jpeg;base64,' + base64.b64encode(encoded.getvalue()).decode('ascii')}}]}],
        'action_only': True, 'max_tokens': 128}).encode('utf-8')
    if args.dry_run:
        print('synthetic request ready; no request sent')
        return
    parser_path = root / 'lumine2/client/lumine2_client/model/action_protocol.py'
    spec = importlib.util.spec_from_file_location('smoke_protocol', parser_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    request = urllib.request.Request(args.endpoint.rstrip('/') + '/v1/chat/completions', data=payload,
                                     headers={'Content-Type': 'application/json'})
    evidence = {'scope': 'synthetic-frame-only', 'expected': 'wait', 'deviceInputSent': False,
                'phoneImagesSent': False, 'businessPassed': False, 'requestBudget': 1}
    if args.goal_only:
        evidence.pop('expected')
    if args.visual_evidence:
        evidence.update(scope='device-ocr-projected-schematic', sourceRunId=report['runId'],
                        observedSurface='existing-broker-dialogue', liveControl=False,
                        firstReplyOcr=any(r['tag']=='broker-first-reply' for r in shapes),
                        boatDockObjective='boat-dock-objective' in sample['uiHints'])
    if args.instruction_file:
        import hashlib
        evidence['instructionSha256'] = hashlib.sha256(instruction.encode('utf-8')).hexdigest()
    if args.dock_route:
        evidence.update(scope='device-observation-route-schematic', observedSurface='dock-objective-near-broker')
    if args.boat_candidate:
        evidence.update(observedSurface='verified-boat-button')
    started = time.monotonic()
    with args.output.open('x', encoding='utf-8') as output:
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                data = json.load(response)
                request_id = response.headers.get('X-Evaluation-Request-Id')
                if request_id:
                    evidence['requestId'] = request_id
            choice = data['choices'][0]
            reply = choice['message']['content']
            evidence['finishReason'] = choice.get('finish_reason')
            evidence['serverElapsedMs'] = data.get('_latency_ms')
            evidence['completionTokens'] = (data.get('usage') or {}).get('completion_tokens')
            _, frames = module.parse_output(reply)
            evidence['nativeFrames'] = [{'mouse': list(mouse), 'keys': keys} for mouse, keys in frames]
            wait = len(frames) == 6 and all(tuple(mouse) == (0, 0, 0) and not keys for mouse, keys in frames)
            evidence['status'] = 'synthetic-wait-observed' if wait else 'unexpected-action'
            if wait and args.visual_evidence:
                evidence['status'] = 'shadow-wait-observed'
            if args.goal_only:
                evidence['status'] = 'native-action-observed'
                evidence['actionKind'] = ('wait' if wait else 'mouse-or-wheel' if any(any(mouse) for mouse, _ in frames) else 'keys')
                evidence['keys'] = sorted({key for _, keys in frames for key in keys})
            if (args.reply_candidate or args.boat_candidate) and len(frames) == 6:
                active = [i for i, (_, keys) in enumerate(frames) if keys == ['LMB']]
                if (active and active == list(range(active[0], active[-1] + 1))
                        and all(not any(mouse) and keys in ([], ['LMB']) for mouse, keys in frames)):
                    evidence['status'] = 'boat-candidate-selected' if args.boat_candidate else 'reply-candidate-selected'
                    evidence['nativeLeftButtonSlices'] = len(active)
            if args.dock_route and len(frames) == 6 and all(not any(mouse) and (not keys or keys == ['a']) for mouse, keys in frames) and any(keys for _, keys in frames):
                evidence['status'] = 'left-segment-selected'
        except urllib.error.HTTPError as error:
            evidence.update(status='request-rejected', httpStatus=error.code)
            try:
                detail = json.loads(error.read(2048)).get('detail')
                if isinstance(detail, str) and len(detail) <= 200 and all(c.isprintable() for c in detail):
                    evidence['serverDetail'] = detail
            except (OSError, ValueError, AttributeError):
                pass
        except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
            evidence.update(status='request-or-protocol-failed', errorType=type(error).__name__)
        evidence['elapsedMs'] = round((time.monotonic() - started) * 1000)
        json.dump(evidence, output, indent=2)
        output.write('\n')
    print(json.dumps(evidence))


if __name__ == '__main__':
    main()
