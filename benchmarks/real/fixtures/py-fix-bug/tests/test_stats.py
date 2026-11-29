from statslib import median


def test_odd():
    assert median([3, 8, 1]) == 3


def test_even():
    assert median([1, 3, 8, 10]) == 5.5
