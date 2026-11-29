from status import label


def test_label_contract():
    assert label() == "OPEN"
