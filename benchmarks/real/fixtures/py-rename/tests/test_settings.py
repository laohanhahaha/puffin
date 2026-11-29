from api import load_cfg
from command import read_options


def test_options():
    assert load_cfg("{}") == read_options("{}") == {}
