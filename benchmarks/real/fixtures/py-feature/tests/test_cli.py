from tasks import main


def test_all(capsys):
    main([])
    assert capsys.readouterr().out.splitlines() == ["send mail", "wash car"]
