import unittest

import json
import os
import tempfile

from analyze import LABELS, decide, label_of, labels_for, overlap, new_packages, prompts
from score import load_samples, tally, tune, write_json


class OverlapTest(unittest.TestCase):
    def test_identical_boxes_overlap_fully(self):
        self.assertEqual(overlap([0, 0, 10, 10], [0, 0, 10, 10]), 1.0)

    def test_disjoint_boxes_do_not_overlap(self):
        self.assertEqual(overlap([0, 0, 10, 10], [20, 20, 30, 30]), 0.0)


class NewPackagesTest(unittest.TestCase):
    def test_a_package_already_on_the_porch_is_not_new(self):
        self.assertEqual(new_packages([[100, 100, 200, 200]], [[102, 98, 201, 199]]), [])

    def test_a_package_somewhere_else_is_new(self):
        self.assertEqual(new_packages([[100, 100, 200, 200]], [[400, 100, 500, 200]]), [[400, 100, 500, 200]])

    def test_everything_is_new_on_an_empty_porch(self):
        self.assertEqual(new_packages([], [[1, 1, 9, 9]]), [[1, 1, 9, 9]])


# One sample a second: (frame index, [(label, confidence, box, share of the box that moved)]).
STILL, MOVING = 0.0, 0.5
BOX = [0, 0, 10, 10]


class DecideTest(unittest.TestCase):
    def test_keeps_the_best_moving_sighting_of_each_label(self):
        samples = [(0, [('person', 0.6, BOX, MOVING)]), (30, [('person', 0.9, BOX, MOVING), ('dog', 0.8, BOX, STILL)])]
        self.assertEqual(decide(samples, [])[0], {'person': (0.9, 30)})

    def test_ignores_sightings_below_the_confidence_cutoff(self):
        self.assertEqual(decide([(0, [('cat', 0.2, BOX, MOVING)])], [])[0], {})
        self.assertEqual(decide([(0, [('cat', 0.2, BOX, MOVING)])], [], confidence={'cat': 0.1})[0], {'cat': (0.2, 0)})

    def test_a_label_can_need_more_movement(self):
        samples = [(0, [('car', 0.9, BOX, 0.2)])]
        self.assertEqual(decide(samples, [], moving_share={'car': 0.35})[0], {})
        self.assertEqual(decide(samples, [], moving_share={'car': 0.1})[0], {'car': (0.9, 0)})

    def test_a_package_counts_when_it_is_still_there_at_the_end_and_was_not_before(self):
        samples = [(0, []), (30, [('package', 0.7, BOX, STILL)])]
        self.assertEqual(decide(samples, []), ({'package': (0.7, 30)}, [BOX]))
        self.assertEqual(decide(samples, [BOX]), ({}, [BOX]))

    def test_an_empty_clip_finds_nothing(self):
        self.assertEqual(decide([], []), ({}, []))


class LabelsTest(unittest.TestCase):
    def test_your_labels_replace_the_defaults_once_you_add_one(self):
        with tempfile.TemporaryDirectory() as clips:
            self.assertEqual(labels_for(clips), LABELS)
            json.dump({'labels': ['person', 'mail carrier']}, open(os.path.join(clips, 'labels.json'), 'w'))
            self.assertEqual(labels_for(clips), ['person', 'mail carrier'])


class PromptsTest(unittest.TestCase):
    def test_the_model_is_asked_for_a_cardboard_box_and_it_counts_as_a_package(self):
        self.assertEqual(prompts(['person', 'package']), ['person', 'cardboard box'])
        self.assertEqual(label_of('cardboard box'), 'package')
        self.assertEqual(label_of('person'), 'person')


class LoadSamplesTest(unittest.TestCase):
    def test_records_each_clips_frame_rate_without_running_the_model_again(self):
        import cv2
        import numpy
        with tempfile.TemporaryDirectory() as clips:
            video = cv2.VideoWriter(os.path.join(clips, 'a.mp4'), cv2.VideoWriter_fourcc(*'mp4v'), 12.5, (64, 48))
            for _ in range(5):
                video.write(numpy.zeros((48, 64, 3), numpy.uint8))
            video.release()
            cache = {'prompts': ['person'], 'clips': {'a.mp4': [[0, []]]}}
            json.dump(cache, open(os.path.join(clips, 'score-cache.json'), 'w'))
            self.assertEqual(load_samples(clips, ['a.mp4'], ['person']), {'a.mp4': [[0, []]]})
            self.assertEqual(json.load(open(os.path.join(clips, 'score-cache.json')))['fps'], {'a.mp4': 12.5})


class TuneTest(unittest.TestCase):
    # Each clip shows a cat the model is only 0.15 sure of, below the default cutoff of 0.25.
    def clips(self, n):
        names = [f'c{i}.mp4' for i in range(n)]
        return [(name, ['cat'], None) for name in names], {name: [[0, [['cat', 0.15, BOX, MOVING]]]] for name in names}

    def test_a_label_is_tuned_once_three_clips_show_it(self):
        clips, samples = self.clips(3)
        confidence, _ = tune(clips, samples, ['cat'], {}, {})
        self.assertLessEqual(confidence['cat'], 0.15)

    def test_fewer_examples_leave_the_cutoffs_alone(self):
        clips, samples = self.clips(2)
        self.assertEqual(tune(clips, samples, ['cat'], {}, {}), ({}, {}))


class WriteJsonTest(unittest.TestCase):
    def test_replaces_a_file_whole_leaving_no_temp_file_behind(self):
        with tempfile.TemporaryDirectory() as clips:
            file = os.path.join(clips, 'detector.json')
            write_json(file, {'old': True})
            write_json(file, {'new': True})
            self.assertEqual(json.load(open(file)), {'new': True})
            self.assertEqual(os.listdir(clips), ['detector.json'])


class TallyTest(unittest.TestCase):
    def test_counts_hits_false_alarms_and_misses_per_label(self):
        counts = tally([(['person', 'package'], ['person', 'car']), (['raccoon'], ['dog'])])
        self.assertEqual(counts['person'], {'hit': 1, 'false': 0, 'missed': 0})
        self.assertEqual(counts['package'], {'hit': 0, 'false': 0, 'missed': 1})
        self.assertEqual(counts['car'], {'hit': 0, 'false': 1, 'missed': 0})
        self.assertEqual(counts['dog'], {'hit': 0, 'false': 1, 'missed': 0})


if __name__ == '__main__':
    unittest.main()
