import argparse


TASKS = [("send mail", True), ("wash car", False)]


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.parse_args(argv)
    for title, done in TASKS:
        print(title)


if __name__ == "__main__":
    main()
