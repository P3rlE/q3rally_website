# Q3Rally web profiles

The Astro garage calls the same-origin PHP endpoint at /api/profile.php.
The existing Apache /api/ alias serves that endpoint. Keep the profile
database outside the site's DocumentRoot and its public aliases.

## Server preparation

Install the PHP 8.3 SQLite extension and msmtp. Create the private
database directory as the Apache user and run the initializer from the
website checkout.

```sh
sudo apt install msmtp
sudo install -d -o www-data -g www-data -m 0700 /var/lib/q3rally-profile
sudo -u www-data php /var/www/q3rally-site/profile-service/init-db.php /var/lib/q3rally-profile
```

Install the SMTP configuration from the template. Put the mailbox
password on one line in the private password file using sudoedit.
These commands prepare a new configuration. Preserve the existing
configuration and password on subsequent deployments.

```sh
sudo install -d -o root -g www-data -m 0750 /etc/q3rally-profile
sudo install -o root -g www-data -m 0640 /var/www/q3rally-site/profile-service/msmtprc.example /etc/q3rally-profile/msmtprc
sudo touch /etc/q3rally-profile/smtp-password
sudo chown root:www-data /etc/q3rally-profile/smtp-password
sudo chmod 0640 /etc/q3rally-profile/smtp-password
sudoedit /etc/q3rally-profile/smtp-password
```

The default public origin is https://www.q3rally.com. Set
Q3RALLY_PROFILE_ORIGIN to the exact origin for a separate test deployment.
The profile cookie requires HTTPS. The defaults for the private state
and mail configuration can be overridden with Q3RALLY_PROFILE_DIR and
Q3RALLY_SMTP_CONFIG.

## Smoke test

Build and serve the site over HTTPS. Visit /garage/ and create an account
with an inbox you control. Follow the confirmation link and enter the
registration password. Sign in, save a setup and sign out. Sign back in
to check that the saved setup is restored. The database is owned by
www-data. Include it in the server backup.

The browser session serves the website only. Game device linking is a
separate flow.

## Paintshop

Run the same initializer for an existing profile database to add private
paint designs and the active design for linked games. Existing accounts,
garage setups and device links are preserved.

Open /garage/#paintshop and choose a vehicle, the body color, stripes
and an optional race number with a surface position. The **Stickers** editor
offers up to eight layers from the supplied Q3Rally set. Choose a surface,
resize, rotate and move each sticker. White motifs can be recolored. Schema
v11 stores the layers in private designs and copies them through the gallery.
Use **Add another sticker** to build up a design, then select the layer you
want to edit from the list. In the preview, drag with the left mouse button
to orbit and with the right mouse button to place the selected layer. On
a touchscreen, use **Place sticker by touch**. Free placement follows
the editable body textures of the original vehicle.
Use **Copy to other side** for separately textured side panels. The
**Keep lettering readable** option starts enabled for decals with text,
including sponsor logos and rally markings.
The source pack is available in `artwork/paintshop-sticker-source.zip`.
Schema v12 stores a separate panel color for every vehicle. The Paintshop
offers **Custom roof color** or **Custom hood color** for open and glass-roofed cars.
Existing designs load with the roof color option off.
A signed-in player
can save and reopen up to 50 designs.
Choose **Use in game** to select a version for the current vehicle.
In a linked Tryout client, open the main menu's garage, select the same
vehicle and load the web setup. Use **Apply setup** after previewing it.
Saving a stock setup from the web garage selects the stock paint for that vehicle.
Rank-locked vehicles can be designed and saved at any rank. Tryout uses the
local driver rank when applying a setup and displays the required rank.

The browser can also generate a PK3 with the vehicle skin, texture and garage
icon. Install it in the game's baseq3r directory while the game is closed and
select the generated paint in the garage after restarting.

The vehicle templates in src/data/paintshopVehicles.json identify the showroom
textures, editable regions and stock skin bindings. Each transport carries one
to four body textures, followed by the garage icon. The client verifies the
texture dimensions and checksum and builds the local skin from the stock skin.

## Paintshop gallery

Schema v10 adds the public gallery. Run the profile database initializer before
enabling the gallery on an existing installation.

Select a saved design in the Paintshop, enter a public creator name and choose
**Publish saved design**. The gallery shows a fixed version of the design and
its preview. To replace it, save the changes and choose **Publish new version**.
Choose **Unpublish** to remove it from the gallery.

Visitors can filter by vehicle and download a PK3. Signed-in players can choose
**Choose garage bay** to save their own copy to an empty bay or replace an
occupied one. Previously imported versions remain available after the creator
replaces or withdraws the listing. The same driver rank requirements apply in Tryout.

## Garage bays

Run the database initializer to upgrade to schema v15. The four bays in the
web garage are the same slots listed as favorites in a linked Tryout client.
Choose an empty bay to save a vehicle, stock paint and wheels. From an
occupied bay, **Open in Paintshop** opens the saved design or starts a new
one for that vehicle. **Save to Bay** saves the design and returns to the
same bay. Existing device uploads also appear in these slots.

The initializer imports favorites from the older deployed Garage schema
and keeps its saved drivers and plates. Each bay can edit both selections.

The garage marks the selected setup for each vehicle as **Ready in Tryout**.
If several bays contain the same model, **Use in Tryout** selects the desired
bay. In the linked client, choose that vehicle, select **Load web setup and
favorites**, and then **Apply setup**. The selected bay supplies the saved
paint version, wheels, driver and plate.

Schema v13 archived textures when a linked game uploaded a favorite.
Schema v14 also archives the editable design when a bay is saved from the
Paintshop or gallery. The archived textures remain available when a private
draft or a published design changes. Older favorites with missing texture
data use stock paint until the bay is given a new design.
