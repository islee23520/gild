import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rv_display_fit import main, pick_best_display_mode  # noqa: F401

if __name__ == '__main__':
    main()
