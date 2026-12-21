"""Scores the detector against the labels you gave clips in the app, and tunes its cutoffs to them.

Usage: score.py <clips dir> [--tune]
Prints hits, false alarms and misses per label. What the model saw in each clip is cached in score-cache.json, so only
newly labeled clips run the model. With --tune, writes to detector.json the cutoffs per label that make fewer mistakes
than the current ones.
"""
import json
import os
import sys

import cv2

from analyze import MOVING_SHARE, decide, labels_for, load_model, prompts, sample

# The model keeps sightings down to FLOOR, so tuning can try any cutoff above it without running the model again.
FLOOR = 0.05
CONFIDENCES = [round(0.05 * i, 2) for i in range(1, 13)]
MOVING_SHARES = [0, 0.01, 0.02, 0.03, 0.05, 0.1, 0.2, 0.35, 0.5]
# A label is tuned only once this many labeled clips show it, so a single clip cannot swing its cutoffs.
MIN_EXAMPLES = 3


def write_json(file, data):
    """Writes to a temp file, then replaces the old one, so a crash mid-write cannot leave a file that will not parse."""
    with open(f'{file}.tmp', 'w') as f:
        json.dump(data, f)
    os.replace(f'{file}.tmp', file)


def tally(pairs):
    """[(labels you gave, labels found)] -> {label: {'hit', 'false', 'missed'}}."""
    counts = {}
    for truth, found in pairs:
        for label in set(truth) | set(found):
            kind = 'hit' if label in truth and label in found else 'missed' if label in truth else 'false'
            counts.setdefault(label, {'hit': 0, 'false': 0, 'missed': 0})[kind] += 1
    return counts


def labeled_clips(clips_dir):
    """[(clip, labels you gave, the camera's clip before it)], oldest first."""
    tags = json.load(open(os.path.join(clips_dir, 'tags.json')))
    names = sorted(n for n in os.listdir(clips_dir) if n.endswith('.mp4'))
    camera = lambda name: name.split('_')[0]
    clips = []
    for i, name in enumerate(names):
        if 'corrected' in tags.get(name, {}):
            before = next((n for n in reversed(names[:i]) if camera(n) == camera(name)), None)
            clips.append((name, tags[name]['corrected'], before))
    return clips


def load_samples(clips_dir, names, labels):
    """What the model saw in each clip, from the cache or by running it. The model sees differently with other words,
    so adding a label or changing what it is asked for empties the cache. Each clip's frame rate is kept too, so the box
    editor can find the frames the model looked at."""
    cache_file = os.path.join(clips_dir, 'score-cache.json')
    cache = json.load(open(cache_file)) if os.path.exists(cache_file) else {}
    if cache.get('prompts') != prompts(labels):
        cache = {'prompts': prompts(labels), 'clips': {}}
    seen, fps = cache['clips'], cache.setdefault('fps', {})
    missing = [n for n in names if n not in seen]
    if missing:
        model = load_model(labels)
        for n in missing:
            seen[n] = sample(os.path.join(clips_dir, n), model, FLOOR)
            write_json(cache_file, cache)
    for n in names:
        fps.setdefault(n, cv2.VideoCapture(os.path.join(clips_dir, n)).get(cv2.CAP_PROP_FPS))
    write_json(cache_file, cache)
    return seen


def score(clips, samples, confidence, moving_share):
    pairs = []
    for name, truth, before in clips:
        known = decide(samples[before], [], confidence, moving_share)[1] if before else []
        pairs.append((truth, list(decide(samples[name], known, confidence, moving_share)[0])))
    return tally(pairs)


def mistakes(counts, label):
    c = counts.get(label, {'false': 0, 'missed': 0})
    return c['false'] + c['missed']


def tune(clips, samples, labels, confidence, moving_share):
    """Per label with enough examples, the cutoffs with the fewest mistakes. Each label's result depends only on its
    own cutoffs, so labels are tuned one at a time. Ties keep the current cutoffs."""
    confidence, moving_share = dict(confidence), dict(moving_share)
    for label in labels:
        if sum(label in truth for _, truth, _ in clips) < MIN_EXAMPLES:
            continue
        best = mistakes(score(clips, samples, confidence, moving_share), label)
        shares = [None] if label == 'package' else MOVING_SHARES
        for c in CONFIDENCES:
            for m in shares:
                trial_c = {**confidence, label: c}
                trial_m = moving_share if m is None else {**moving_share, label: m}
                found = mistakes(score(clips, samples, trial_c, trial_m), label)
                if found < best:
                    best, confidence, moving_share = found, trial_c, trial_m
    return confidence, moving_share


def report(counts, labels):
    for label in labels:
        if label in counts:
            c = counts[label]
            print(f"{label:10} hit {c['hit']:3}  false alarm {c['false']:3}  missed {c['missed']:3}")
    total = sum(c['false'] + c['missed'] for c in counts.values())
    print(f"mistakes: {total}")


def main(clips_dir, tuning):
    clips = labeled_clips(clips_dir)
    labels = labels_for(clips_dir)
    samples = load_samples(clips_dir, sorted({n for name, _, before in clips for n in (name, before) if n}), labels)
    settings_file = os.path.join(clips_dir, 'detector.json')
    settings = json.load(open(settings_file)) if os.path.exists(settings_file) else {}
    confidence = settings.get('confidence', {})
    moving_share = {**MOVING_SHARE, **settings.get('moving_share', {})}
    print(f"{len(clips)} labeled clips")
    report(score(clips, samples, confidence, moving_share), labels)
    if tuning:
        tuned = tune(clips, samples, labels, confidence, moving_share)
        if tuned != (confidence, moving_share):
            write_json(settings_file, {'confidence': tuned[0], 'moving_share': tuned[1]})
            print('tuned:')
            report(score(clips, samples, *tuned), labels)


if __name__ == '__main__':
    main(sys.argv[1], '--tune' in sys.argv)
