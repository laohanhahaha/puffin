import json

import pytest

from puffin.phases.plan import parse_plan
from puffin.phases.team_plan import plan_batches


def task(name, files, **options):
    return dict(id=name, title=name, acceptance='tests pass', status='pending', files=files, **options)


def parse(tasks):
    return parse_plan(json.dumps(dict(goal='changes', subtasks=tasks, test_command='check', docs_to_update=[])),
                      {'testCommandSource':'inferred'})['subtasks']


def test_missing_optional_fields_preserve_old_plan():
    tasks = [task('a', ['lib.py'])]
    assert parse(tasks) == tasks


@pytest.mark.parametrize('deps', [['self'], ['later'], ['missing'], 'self', [None]])
def test_dependencies_must_refer_to_earlier_ids(deps):
    with pytest.raises(ValueError, match='depends_on'):
        parse([task('self', [], depends_on=deps), task('later', [])])


def test_batches_respect_dependencies_capacity_and_unknown_writes():
    tasks = parse([task('a',['a.py']), task('b',['b.py']), task('c',[],kind='investigate'),
                   task('d',[],depends_on=['a']), task('e',['z'],depends_on=['b','c'])])
    assert plan_batches(tasks, 2) == [['a','b'],['c'],['d'],['e']]


def test_path_comparison_matches_platform():
    tasks = parse([task('a', ['Src/a.py']),task('b', ['src/A.py'])])
    assert plan_batches(tasks, 4, platform='nt') == [['a'],['b']]
    assert plan_batches(tasks, 4, platform='posix') == [['a','b']]
