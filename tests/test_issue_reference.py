import pytest

from puffin.cli import main


@pytest.mark.parametrize('value', ['0','-2','word'])
def test_issue_number_must_be_positive(value):
    with pytest.raises(SystemExit):
        main(['--repo','https://github.com/test/example','--issue',value,'--','one task'])
