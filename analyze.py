"""Finds what is in a clip: samples one frame per second and runs YOLO-World with a word list: labels.json next to the
clip if you added your own labels in the app, else the default labels.json here.

Usage: analyze.py <clip.mp4> <thumb.jpg> [known_packages.json]
Prints {"labels": {label: best_confidence}, "packages": [boxes], "seen": samples, "fps": frames a second} as JSON,
samples being what the model saw once a second (see sample), for the box editor. Saves the best frame of the first label
(labels.json is in priority order, so a raccoon beats a person) to thumb.jpg. Cutoffs tuned to the user's labels by
score.py are read from detector.json next to the clip, if there is one.

Only what is moving counts, except packages: a package is still, so a package counts when it is on the porch at the end
of the clip and was not among the known_packages left at the end of the previous clip.
"""
import json
import os
import sys

import cv2
from ultralytics import YOLOWorld

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULTS = json.load(open(os.path.join(HERE, 'labels.json')))
LABELS = DEFAULTS['labels']
# Words the model finds a thing by better than by its label: on porch footage it found none of the packages when asked
# for "package", but most of them when asked for "cardboard box".
PROMPTS = DEFAULTS['prompts']
DEFAULT_CONFIDENCE = 0.25
# A box needs this share of its pixels to change over half a second to count as moving. Cars need far more, so a person
# walking in front of a parked car does not count as the car moving.
MOVING_SHARE = {'car': 0.35}
DEFAULT_MOVING_SHARE = 0.03
SAME_PACKAGE = 0.5
WEIGHTS = os.path.join(HERE, 'models', 'yolov8s-worldv2.pt')


def overlap(a, b):
    """Intersection over union of two [x1, y1, x2, y2] boxes."""
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    inter = max(w, 0) * max(h, 0)
    return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def new_packages(known, current):
    return [box for box in current if not any(overlap(box, was) > SAME_PACKAGE for was in known)]


def moving_share(now, later, box):
    """Share of pixels inside box [x1, y1, x2, y2] that changed between two frames."""
    change = cv2.absdiff(cv2.cvtColor(now, cv2.COLOR_BGR2GRAY), cv2.cvtColor(later, cv2.COLOR_BGR2GRAY))
    change = cv2.threshold(cv2.GaussianBlur(change, (5, 5), 0), 25, 1, cv2.THRESH_BINARY)[1]
    x1, y1, x2, y2 = (int(v) for v in box)
    area = change[y1:y2, x1:x2]
    return float(area.mean()) if area.size else 0.0


def labels_for(clips_dir):
    file = os.path.join(clips_dir, 'labels.json')
    return json.load(open(file))['labels'] if os.path.exists(file) else LABELS


def prompts(labels):
    return [PROMPTS.get(label, label) for label in labels]


def label_of(prompt):
    return next((label for label, p in PROMPTS.items() if p == prompt), prompt)


def load_model(labels):
    model = YOLOWorld(WEIGHTS)
    model.set_classes(prompts(labels))
    return model


def sample(clip, model, floor):
    """Runs the model on one frame a second, keeping sightings at or above floor.

    Returns [(frame index, [(label, confidence, box, share of the box that moved over the next half second)])].
    """
    video = cv2.VideoCapture(clip)
    step = int(video.get(cv2.CAP_PROP_FPS) or 30)
    half = step // 2
    samples = []
    pending = None
    index = 0
    while True:
        ok, frame = video.read()
        if not ok:
            break
        if index % step == 0:
            pending = (index, frame, model.predict(frame, conf=floor, verbose=False)[0].boxes)
        if pending and index == pending[0] + half:
            start, before, boxes = pending
            samples.append((start, [(label_of(model.names[int(b.cls)]), float(b.conf), b.xyxy[0].tolist(),
                                     moving_share(before, frame, b.xyxy[0].tolist())) for b in boxes]))
            pending = None
        index += 1
    return samples


def decide(samples, known_packages, confidence=None, moving_share=MOVING_SHARE):
    """Picks what the clip shows from its samples: {label: (best confidence, frame index)}, and the package boxes
    on the porch at the end. confidence and moving_share are cutoffs per label; others use the defaults."""
    confidence = confidence or {}
    sure = lambda label, conf: conf >= confidence.get(label, DEFAULT_CONFIDENCE)
    best = {}
    for index, found in samples:
        for label, conf, box, share in found:
            moving = share >= moving_share.get(label, DEFAULT_MOVING_SHARE)
            if label != 'package' and sure(label, conf) and moving and conf > best.get(label, (0,))[0]:
                best[label] = (conf, index)
    last_index, last = samples[-1] if samples else (None, [])
    packages = [(conf, box) for label, conf, box, _ in last if label == 'package' and sure(label, conf)]
    boxes = [box for _, box in packages]
    fresh = new_packages(known_packages, boxes)
    if fresh:
        best['package'] = (max(conf for conf, box in packages if box in fresh), last_index)
    return best, boxes


def settings_for(clip):
    """The cutoffs score.py tuned for this camera's clips folder, if any."""
    file = os.path.join(os.path.dirname(clip), 'detector.json')
    return json.load(open(file)) if os.path.exists(file) else {}


def analyze(clip, thumb, known_packages):
    settings = settings_for(clip)
    confidence = settings.get('confidence', {})
    labels = labels_for(os.path.dirname(clip))
    samples = sample(clip, load_model(labels), min([DEFAULT_CONFIDENCE, *confidence.values()]))
    best, boxes = decide(samples, known_packages, confidence, {**MOVING_SHARE, **settings.get('moving_share', {})})
    present = [label for label in labels if label in best]
    if present:
        video = cv2.VideoCapture(clip)
        video.set(cv2.CAP_PROP_POS_FRAMES, best[present[0]][1])
        ok, frame = video.read()
        if ok:
            cv2.imwrite(thumb, frame)
    fps = cv2.VideoCapture(clip).get(cv2.CAP_PROP_FPS)
    return {'labels': {label: round(best[label][0], 2) for label in present}, 'packages': boxes, 'seen': samples, 'fps': fps}


if __name__ == '__main__':
    known = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else []
    print(json.dumps(analyze(sys.argv[1], sys.argv[2], known)))
