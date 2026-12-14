"""E1: the table of the feed's error per category group, minutes ahead and feed delay band.

The error of a stop is its final delay minus the delay the feed forecast for it at an as-of
moment, each in whole minutes truncated toward zero. Per key the table stores, on whole minutes
from -15 to +60, how many observed errors are at or above each minute, with the cancelled stops
and the runs behind the key. From it the reader answers the bound the final delay stays under in
8 of 10 cases and the chances of 6 and 16 minutes late (docs/forecasting.md, E1).
"""
